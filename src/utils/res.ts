export type Result<TValue = unknown> =
    | {
          result: 'Succeeded'
          data: TValue
      }
    | {
          result: 'Failed'
          code: ErrorType
          message: string
          errors?: Record<string, string>
      }
export type ErrorType =
    | 'NOT_FOUND'
    | 'INVALID_PARAMS'
    | 'ALREADY_EXISTS'
    | 'UPSTREAM_ERROR'
    | 'UNAVAILABLE'
    | 'FORBIDDEN'
    | 'RATE_LIMITED'
    | 'LIMIT_EXCEEDED'
export function Ok<TValue>(data: TValue): Result<TValue> {
    return { result: 'Succeeded', data }
}

export function Err(
    code: ErrorType,
    message: string,
    errors?: Record<string, string>,
): Result<never> {
    return { result: 'Failed', code, message, errors }
}
