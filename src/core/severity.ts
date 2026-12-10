// Gravità di una segnalazione. In un modulo a sé: la usano sia le regole delle caselle sia quelle del DNS,
// che altrimenti si importerebbero a vicenda.
export type Severity = 'ok' | 'info' | 'warn' | 'crit';
export const SEVERITY_RANK: Record<Severity, number> = { ok: 0, info: 1, warn: 2, crit: 3 };
