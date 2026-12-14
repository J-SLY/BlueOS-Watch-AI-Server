import crypto from 'crypto';

type PayParams = Record<string, string | number | undefined | null>;

/**
 * 按易支付 V2 规则生成待签名串：剔除 sign / sign_type / 空值（保留 "0"），
 * 参数名 ASCII 升序，key=value 用 & 拼接，值不做 URL 编码。
 */
function canonicalize(params: PayParams): string {
  return Object.keys(params)
    .filter((k) => {
      if (k === 'sign' || k === 'sign_type') return false;
      const v = params[k];
      return v !== undefined && v !== null && String(v).trim() !== '';
    })
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&');
}

/**
 * 兼容 PEM 与裸 Base64 DER（config.json 里存的是 PKCS#8 / SPKI DER）。
 */
function loadPrivateKey(key: string): crypto.KeyObject {
  const trimmed = key.trim();
  if (trimmed.includes('-----BEGIN')) return crypto.createPrivateKey(trimmed);

  const der = Buffer.from(trimmed, 'base64');
  try {
    return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
  } catch {
    return crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs1' });
  }
}

function loadPublicKey(key: string): crypto.KeyObject {
  const trimmed = key.trim();
  if (trimmed.includes('-----BEGIN')) return crypto.createPublicKey(trimmed);

  const der = Buffer.from(trimmed, 'base64');
  try {
    return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch {
    return crypto.createPublicKey({ key: der, format: 'der', type: 'pkcs1' });
  }
}

/**
 * 易支付 V2 请求签名
 * @param params 业务参数（不含 sign / sign_type）
 * @param privateKey 商户私钥（PEM 或裸 Base64 DER）
 */
export function signParams(params: PayParams, privateKey: string): string {
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(canonicalize(params), 'utf8');
  return signer.sign(loadPrivateKey(privateKey), 'base64');
}

/**
 * 易支付 V2 回调验签（平台私钥签名，商户用平台公钥验证）
 * @param params 回调原始参数（含 sign，sign / sign_type 不参与签名）
 * @param publicKey 平台公钥（PEM 或裸 Base64 DER）
 */
export function verifyParams(params: PayParams, publicKey: string): boolean {
  const signature = params.sign;
  if (typeof signature !== 'string' || signature === '') return false;

  try {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(canonicalize(params), 'utf8');
    return verifier.verify(loadPublicKey(publicKey), signature, 'base64');
  } catch {
    return false;
  }
}
