export function mapToSafeInteger(
  value: number | string,
  field: string,
): number {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError(
      `Database value for ${field} exceeds JavaScript's safe integer range.`,
    );
  }
  return amount;
}
