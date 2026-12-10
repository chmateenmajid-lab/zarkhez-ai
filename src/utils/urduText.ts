export function containsUrduScript(text: string) {
  return /[\u0600-\u06FF]/.test(text);
}

export function isPrimarilyUrduText(text: string) {
  const arabicCount = text.match(/[\u0600-\u06FF]/g)?.length ?? 0;
  const latinCount = text.match(/[A-Za-z]/g)?.length ?? 0;
  return arabicCount > 0 && arabicCount > latinCount;
}
