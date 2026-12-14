# 修复网关当前实现的基础问题

## Context

当前实现是 Express 5 + TypeScript + Drizzle/better-sqlite3 + dotenv。审查确认以下可执行问题：

- `GET /api/user/query/:id` 只 `console.log`，不结束响应，请求会一直挂起。
- 错误中间件用 `any` 并直接 `res.status(err.status)`；普通 Error 会让错误处理器自己抛 `RangeError`，且 500 的内部 message 会返回给客户端。
- `dotenv.config()` 写在 `import app` 之后。ESM 会先求值 `app` 的整个依赖图，之后任何模块级读取 env 的代码都拿不到 `.env` 的值；dotenv 18 还会打印注入日志。
- `data/` 目录不存在时 `better-sqlite3` 的 `new Database()` 直接抛 `SQLITE_CANTOPEN`；`drizzle-kit push` 同样需要目录存在。
- `process.env.PORT || 3000` 得到字符串；非数字字符串会被 Node 当成 Unix socket path，而不是报端口错误。
- `.gitignore` 没有忽略 SQLite WAL/SHM 文件。

目标：保持现有的 `src/app.ts`、`src/api/*`、`src/db/*` 结构与依赖方向，修正上述问题，不引入新分层或新依赖。

## Approach

1. 环境变量改由 Node 内置机制加载
    - `package.json` 脚本改为：
        - `"dev": "node --env-file-if-exists=.env --watch src/server.ts"`
        - `"start": "node --env-file-if-exists=.env src/server.ts"`
    - 执行 `npm uninstall dotenv @types/dotenv`（`@types/dotenv` 是废弃 stub，dotenv 自带类型）。
    - `src/server.ts` 删除 `import dotenv from 'dotenv'` 和 `dotenv.config()`。
    - `src/server.ts` 改为数字端口并校验：
        ```ts
        const rawPort = process.env.PORT?.trim() || '3000'
        const port = Number(rawPort)

        if (!Number.isInteger(port) || port < 0 || port > 65535) {
            throw new Error(`Invalid PORT: ${rawPort}`)
        }
        ```
    - 保留默认 3000；`.env.example` 不变。

2. `src/app.ts` 修正错误中间件
    - 在 `app.use` 前新增：
        ```ts
        function getStatus(err: unknown): number {
            if (
                typeof err === 'object' &&
                err !== null &&
                'status' in err &&
                typeof err.status === 'number' &&
                err.status >= 400 &&
                err.status < 600
            ) {
                return err.status
            }

            return 500
        }
        ```
    - 错误中间件签名改为 `(err: unknown, _req: Request, res: Response, next: NextFunction)`，保留 4 个参数。
    - 先判断 `if (res.headersSent) return next(err);`。
    - `const status = getStatus(err);`
    - `status >= 500` 时 `console.error(err)`，响应固定 `{ error: 'Internal Server Error' }`。
    - 4xx 时响应 `{ error: err instanceof Error ? err.message : 'Request failed' }`。
    - 这样 body-parser 的 400 仍返回具体原因，未知 500 不泄露内部信息，且不会因非法 status 二次抛错。

3. `src/api/user/user.ts` 实现查询并结束响应
    - 增加导入：
        ```ts
        import { eq } from 'drizzle-orm'

        import { db } from '../../db/index.ts'
        import { users } from '../../db/schema.ts'
        ```
    - `/query/:id` handler 改为同步处理：
        ```ts
        const id = Number(req.params.id)

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ error: 'Invalid user id' })
        }

        const user = db.select().from(users).where(eq(users.id, id)).get()

        if (!user) {
            return res.status(404).json({ error: 'User not found' })
        }

        return res.json({ user })
        ```
    - 路径 `/query/:id` 和挂载点 `/api/user` 不变；删除 `console.log`。

4. `src/db/index.ts` 确保数据目录存在
    - 增加 `import fs from 'node:fs'`。
    - 在 `new Database(dbPath)` 之前：
        ```ts
        fs.mkdirSync(path.dirname(dbPath), {
            recursive: true,
        })
        ```

5. 数据目录与 WAL 文件
    - 新建空文件 `data/.gitkeep`，保证 fresh clone 后 `npm run db:push` 时 `data/` 存在。
    - `.gitignore` 追加：
        ```
        *.sqlite-wal
        *.sqlite-shm
        ```
    - 不修改现有 `data/db.sqlite` 内容。

不修改 README、空路由 `src/api/llm/llm.ts`、未使用的 `zod` 依赖，也不新增 404 中间件或日志抽象。

## Critical files & anchors

- `src/server.ts` — dotenv 调用、PORT 解析、`app.listen`
- `src/app.ts` — 唯一的 4 参数错误中间件
- `src/api/user/user.ts` — `/query/:id` handler
- `src/db/index.ts` — `dbPath` 与 `new Database(dbPath)`
- `package.json` — `dev`/`start` 脚本与 dotenv 依赖
- `.gitignore`、`data/.gitkeep`

## Verification

1. `npm run typecheck` 通过。
2. 插入临时用户：
    ```sh
    node -e "const D=require('better-sqlite3');const d=new D('data/db.sqlite');const r=d.prepare('insert into users (serial_number) values (?)').run('VERIFY-ROW');console.log(r.lastInsertRowid);d.close()"
    ```
    记录输出的 id。
3. 启动服务（3000 当前被本机 Docker 容器 `snowluma` 占用；显式环境变量优先于 env 文件）：
    ```sh
    PORT=3100 npm run dev
    ```
4. 用 curl 验证：
    - `GET http://127.0.0.1:3100/api/user/query/<id>` → `200`，`body.user.serialNumber === 'VERIFY-ROW'`
    - `GET http://127.0.0.1:3100/api/user/query/abc` → `400 {"error":"Invalid user id"}`
    - `GET http://127.0.0.1:3100/api/user/query/999999` → `404 {"error":"User not found"}`
    - `POST http://127.0.0.1:3100/api/user/query/1 -H 'Content-Type: application/json' -d '{'` → `400` JSON，证明 body-parser 错误由新中间件处理
5. 删除临时用户并停止服务：
    ```sh
    node -e "const D=require('better-sqlite3');const d=new D('data/db.sqlite');d.prepare('delete from users where serial_number = ?').run('VERIFY-ROW');d.close()"
    ```
6. 可选：`PORT=abc node --env-file-if-exists=.env src/server.ts` → 抛出 `Invalid PORT: abc`，不监听。

## Assumptions

- `/api/user/query/:id` 的语义是查询 `users` 表并返回该行，响应形状为 `{ user: { id, serialNumber } }`。
- 端口 0 被视为合法的临时端口；生产使用 1–65535。
- 3000 端口冲突是环境问题，不改代码默认端口；需要 3000 时由使用者停止或重映射 Docker 容器 `snowluma`。
