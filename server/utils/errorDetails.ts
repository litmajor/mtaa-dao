export function formatErrorDetails(error: unknown): string {
  if (error instanceof Error) {
    const details = error as Error & { code?: unknown; errno?: unknown; syscall?: unknown };
    const metadata = [details.code, details.errno, details.syscall]
      .filter((value) => typeof value === 'string' || typeof value === 'number')
      .map((value) => String(value));
    return `${error.name}: ${error.message}${metadata.length ? ` (${metadata.join(', ')})` : ''}`;
  }

  if (error && typeof error === 'object') {
    const record = error as Record<string, unknown>;
    const fields = ['name', 'message', 'code', 'errno', 'syscall']
      .filter((field) => field in record)
      .map((field) => {
        const value = record[field];
        return typeof value === 'string' || typeof value === 'number'
          ? `${field}=${value}`
          : undefined;
      })
      .filter((value): value is string => value !== undefined);
    let type = 'Object';
    try {
      type = Object.getPrototypeOf(error)?.constructor?.name || type;
    } catch {
      type = 'Object';
    }
    return fields.length ? `${type}: ${fields.join(', ')}` : `${type} without readable error details`;
  }

  return String(error);
}
