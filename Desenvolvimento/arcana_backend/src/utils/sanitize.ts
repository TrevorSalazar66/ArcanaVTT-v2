import { AppError } from '../middlewares/error_handler';

/**
 * Remove caracteres de controle perigosos (C0, exceto quebra de linha e tabulação),
 * normaliza espaços nas extremidades e limita o comprimento máximo do texto.
 */
export function sanitizeText(raw: string, maxLen = 2000): string {
  const cleaned = raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim();
  if (cleaned.length <= maxLen) {
    return cleaned;
  }
  return cleaned.slice(0, maxLen).trim();
}

/**
 * Valida que uma URL externa informada pelo usuário utiliza estritamente HTTPS
 * e não possui esquemas perigosos (`javascript:`, `data:`, `http://`, etc.).
 * Retorna string vazia se `raw` for vazio/apenas espaços.
 */
export function sanitizeUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return '';
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AppError(
      400,
      'INVALID_URL',
      'URL invalida. Informe um endereco HTTPS valido.',
    );
  }

  if (parsed.protocol !== 'https:') {
    throw new AppError(
      400,
      'INVALID_URL',
      'Apenas URLs com protocolo HTTPS sao permitidas.',
    );
  }

  return parsed.toString();
}
