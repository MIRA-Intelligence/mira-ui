// Absolute paths reported by a remote server that can be remembered for a host
// and sent back as an argument next time. Anything with control characters or
// backslashes is not remembered (discovery still finds it each time).
export function isRememberablePath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 1 && value.length <= 1024
    && value.startsWith('/') && !/[\u0000-\u001f\u007f\\]/.test(value)
}
