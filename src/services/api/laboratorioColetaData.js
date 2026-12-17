// A data operacional pertence ao exame, não ao protocolo inteiro.
export const recoletaDateEnabled = () => import.meta.env.VITE_LAB_RECOLETA_ENABLED === 'true';

export const coletaRelation = 'coleta:lab_attendance_exams!lab_results_attendance_exam_fk(collection_date)';

export function collectionDateFromResult(row, originalDate) {
    if (!row) return originalDate || null; // solicitação legada sem resultado
    if (row.status === 'AGUARDANDO_RECOLETA') return null;
    if (row.collection_version === 0) return originalDate || null;
    if (!Number.isInteger(row.collection_version) || row.collection_version <= 0) return null;
    const linked = Array.isArray(row.coleta) ? row.coleta[0] : row.coleta;
    return linked?.collection_date || null;
}

export function matchesCollectionDate(row, originalDate, from, to) {
    if (!from && !to) return true;
    const date = collectionDateFromResult(row, originalDate);
    return Boolean(date && (!from || date >= from) && (!to || date <= to));
}
