/**
 * Money is added up and stored as whole pesewas, because decimals such as 0.1 + 0.2
 * do not add up exactly. Cedis are only for showing and for the phone app's API.
 */
export function toPesewas(cedis: unknown): number {
  const pesewas = Math.round((Number(cedis) || 0) * 100);
  return pesewas === 0 ? 0 : pesewas;
}

export function toCedis(pesewas: number): number {
  return pesewas / 100;
}
