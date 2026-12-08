/**
 * citologiaHelpers.js
 * Utilitários específicos e isolados para o exame CIT (Citologia Oncótica Cérvico-Vaginal).
 */

export const CITOLOGIA_EXAM_CODE = 'CIT';

export const LAB_EXAM_CATEGORIES = {
    GERAIS: 'GERAIS',
    CITOLOGIA: 'CITOLOGIA'
};

export const CITOLOGIA_REPORT_TITLE = 'CITOLOGIA ONCÓTICA CÉRVICO-VAGINAL';

export const CITOLOGIA_TECHNICAL_NOTE =
    'Nota: Laudo citológico baseado em Padronização do sistema Bethesda 2014/Nomenclatura Brasileira para laudos citopatológicos cervicais 2020.';

export const CITOLOGIA_PARAM_CODES = {
    PROTOCOLO_CITOLOGIA: 'PROTOCOLO_CITOLOGIA',
    TIPO_AMOSTRA: 'TIPO_AMOSTRA',
    ADEQUABILIDADE_AMOSTRA: 'ADEQUABILIDADE_AMOSTRA',
    EPITELIOS_PRESENTES: 'EPITELIOS_PRESENTES',
    ALTERACOES_CELULARES_BENIGNAS: 'ALTERACOES_CELULARES_BENIGNAS',
    MICROBIOLOGIA: 'MICROBIOLOGIA',
    INTERPRETACAO_RESULTADO: 'INTERPRETACAO_RESULTADO'
};

export const CITOLOGIA_PARAM_ORDER = [
    CITOLOGIA_PARAM_CODES.PROTOCOLO_CITOLOGIA,
    CITOLOGIA_PARAM_CODES.TIPO_AMOSTRA,
    CITOLOGIA_PARAM_CODES.ADEQUABILIDADE_AMOSTRA,
    CITOLOGIA_PARAM_CODES.EPITELIOS_PRESENTES,
    CITOLOGIA_PARAM_CODES.ALTERACOES_CELULARES_BENIGNAS,
    CITOLOGIA_PARAM_CODES.MICROBIOLOGIA,
    CITOLOGIA_PARAM_CODES.INTERPRETACAO_RESULTADO
];

export const CITOLOGIA_SHORT_PARAM_CODES = new Set([
    CITOLOGIA_PARAM_CODES.PROTOCOLO_CITOLOGIA,
    CITOLOGIA_PARAM_CODES.TIPO_AMOSTRA,
    CITOLOGIA_PARAM_CODES.ADEQUABILIDADE_AMOSTRA
]);

export const CITOLOGIA_MULTILINE_PARAM_CODES = new Set([
    CITOLOGIA_PARAM_CODES.EPITELIOS_PRESENTES,
    CITOLOGIA_PARAM_CODES.ALTERACOES_CELULARES_BENIGNAS,
    CITOLOGIA_PARAM_CODES.MICROBIOLOGIA,
    CITOLOGIA_PARAM_CODES.INTERPRETACAO_RESULTADO
]);

export function isCitologiaExam(examCode) {
    return String(examCode || '').trim().toUpperCase() === CITOLOGIA_EXAM_CODE;
}

export function matchesExamCategory(examCode, category) {
    if (category === undefined || category === null || String(category).trim() === '') {
        return true;
    }

    const normalizedCategory = String(category).trim().toUpperCase();
    const normalizedCode = String(examCode || '').trim().toUpperCase();

    if (!normalizedCode) {
        return false;
    }

    if (normalizedCategory === LAB_EXAM_CATEGORIES.CITOLOGIA) {
        return isCitologiaExam(normalizedCode);
    }

    if (normalizedCategory === LAB_EXAM_CATEGORIES.GERAIS) {
        return !isCitologiaExam(normalizedCode);
    }

    return true;
}

export function getCitologiaParamCode(param) {
    return String(param?.parameter_code || param?.code || '').trim().toUpperCase();
}

export function isCitologiaShortParam(paramOrCode) {
    const code = typeof paramOrCode === 'string'
        ? paramOrCode.trim().toUpperCase()
        : getCitologiaParamCode(paramOrCode);
    return CITOLOGIA_SHORT_PARAM_CODES.has(code);
}

export function isCitologiaMultilineParam(paramOrCode) {
    const code = typeof paramOrCode === 'string'
        ? paramOrCode.trim().toUpperCase()
        : getCitologiaParamCode(paramOrCode);
    return CITOLOGIA_MULTILINE_PARAM_CODES.has(code);
}

export function sortCitologiaParameters(params = []) {
    if (!Array.isArray(params)) return [];
    return [...params].sort((a, b) => {
        const codeA = getCitologiaParamCode(a);
        const codeB = getCitologiaParamCode(b);
        const idxA = CITOLOGIA_PARAM_ORDER.indexOf(codeA);
        const idxB = CITOLOGIA_PARAM_ORDER.indexOf(codeB);

        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;

        return (a?.display_order || 0) - (b?.display_order || 0);
    });
}

export const CITOLOGIA_PARAM_LABELS = {
    [CITOLOGIA_PARAM_CODES.PROTOCOLO_CITOLOGIA]: 'Protocolo interno',
    [CITOLOGIA_PARAM_CODES.TIPO_AMOSTRA]: 'Tipo de amostra',
    [CITOLOGIA_PARAM_CODES.ADEQUABILIDADE_AMOSTRA]: 'Adequabilidade da amostra',
    [CITOLOGIA_PARAM_CODES.EPITELIOS_PRESENTES]: 'Epitélios presentes na amostra',
    [CITOLOGIA_PARAM_CODES.ALTERACOES_CELULARES_BENIGNAS]: 'Alterações celulares benignas',
    [CITOLOGIA_PARAM_CODES.MICROBIOLOGIA]: 'Microbiologia',
    [CITOLOGIA_PARAM_CODES.INTERPRETACAO_RESULTADO]: 'Interpretação/resultado'
};

export function getCitologiaRawValue(param) {
    if (!param) return '';
    if (param.value_text !== null && param.value_text !== undefined) {
        return String(param.value_text);
    }
    if (param.value_numeric !== null && param.value_numeric !== undefined) {
        return String(param.value_numeric);
    }
    return '';
}

export function splitCitologiaTextIntoChunks(rawText, maxChunkChars = 650) {
    const text = String(rawText ?? '');
    if (!text.trim()) return [];

    // Preserva quebras de linha agrupando por parágrafos (\n) e subdividindo parágrafos muito extensos sem truncar
    const rawLines = text.split(/\r?\n/);
    const chunks = [];

    for (let i = 0; i < rawLines.length; i += 1) {
        const line = rawLines[i];
        if (line.length <= maxChunkChars) {
            chunks.push(line);
            continue;
        }

        let remaining = line;
        while (remaining.length > maxChunkChars) {
            let cutIndex = remaining.lastIndexOf(' ', maxChunkChars);
            if (cutIndex < Math.floor(maxChunkChars * 0.5)) {
                cutIndex = maxChunkChars;
            }
            chunks.push(remaining.slice(0, cutIndex).trimEnd());
            remaining = remaining.slice(cutIndex).trimStart();
        }
        if (remaining.length > 0) {
            chunks.push(remaining);
        }
    }

    return chunks;
}

export function formatCitologiaCollectionDate(value) {
    if (!value) return 'Não informada';
    const str = String(value).trim();
    if (!str) return 'Não informada';
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(str)) return str;
    const match = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return 'Não informada';
    const [, year, month, day] = match;
    return `${day}/${month}/${year}`;
}

export function buildCitologiaReportData(selectedExam, examDetails = []) {
    const orderedParams = sortCitologiaParameters(examDetails || []);
    const paramByCode = new Map();
    orderedParams.forEach((param) => {
        const code = getCitologiaParamCode(param);
        if (code && !paramByCode.has(code)) {
            paramByCode.set(code, param);
        }
    });

    const protocolParam = paramByCode.get(CITOLOGIA_PARAM_CODES.PROTOCOLO_CITOLOGIA) || null;
    const protocolValue = getCitologiaRawValue(protocolParam).trim();
    const rawExamCollectionDate =
        selectedExam && Object.prototype.hasOwnProperty.call(selectedExam, 'exam_collection_date')
            ? selectedExam.exam_collection_date
            : (selectedExam?.attendance_exam?.collection_date ?? null);
    const collectionDateValue = formatCitologiaCollectionDate(rawExamCollectionDate);

    const blocks = [
        {
            key: 'cit-header',
            kind: 'header',
            title: CITOLOGIA_REPORT_TITLE,
            protocolLabel: CITOLOGIA_PARAM_LABELS[CITOLOGIA_PARAM_CODES.PROTOCOLO_CITOLOGIA],
            protocolValue,
            collectionDateLabel: 'Data da coleta',
            collectionDateValue
        }
    ];

    const bodyCodes = CITOLOGIA_PARAM_ORDER.filter(
        (code) => code !== CITOLOGIA_PARAM_CODES.PROTOCOLO_CITOLOGIA
    );

    bodyCodes.forEach((code) => {
        const param = paramByCode.get(code) || null;
        const label =
            (param?.parameter_name || param?.name || '').trim() ||
            CITOLOGIA_PARAM_LABELS[code] ||
            code;
        const rawValue = getCitologiaRawValue(param);
        const hasContent = rawValue.trim().length > 0;

        if (!hasContent) {
            blocks.push({
                key: `cit-param-${code}-empty`,
                kind: 'field',
                code,
                label,
                text: '',
                isEmpty: true,
                isFirstOfField: true,
                isLastOfField: true
            });
            return;
        }

        const chunks = splitCitologiaTextIntoChunks(rawValue);
        chunks.forEach((chunk, chunkIdx) => {
            blocks.push({
                key: `cit-param-${code}-${chunkIdx}`,
                kind: 'field',
                code,
                label: chunkIdx === 0 ? label : '',
                text: chunk,
                isEmpty: false,
                isFirstOfField: chunkIdx === 0,
                isLastOfField: chunkIdx === chunks.length - 1
            });
        });
    });

    blocks.push({
        key: 'cit-technical-note',
        kind: 'technical_note',
        text: CITOLOGIA_TECHNICAL_NOTE
    });

    return {
        title: CITOLOGIA_REPORT_TITLE,
        protocolValue,
        blocks
    };
}

export function paginateCitologiaBlockHeights(
    blockHeights = [],
    availableHeight,
    continuationHeaderHeight = 46
) {
    if (!Array.isArray(blockHeights) || blockHeights.length === 0) {
        return [];
    }

    const safeAvailable = Number.isFinite(availableHeight) && availableHeight > 0
        ? availableHeight
        : Infinity;

    const slices = [];
    let currentStart = 0;
    let currentUsed = 0;

    for (let i = 0; i < blockHeights.length; i += 1) {
        const blockHeight = Math.max(0, Number(blockHeights[i]) || 0);
        const isFirstPage = slices.length === 0;
        const pageLimit = isFirstPage
            ? safeAvailable
            : Math.max(60, safeAvailable - continuationHeaderHeight);

        if (i > currentStart && currentUsed + blockHeight > pageLimit) {
            slices.push({
                blockStart: currentStart,
                blockEnd: i - 1,
                usedHeight: isFirstPage ? currentUsed : currentUsed + continuationHeaderHeight,
                isContinuation: !isFirstPage
            });
            currentStart = i;
            currentUsed = blockHeight;
        } else {
            currentUsed += blockHeight;
        }
    }

    const isLastFirstPage = slices.length === 0;
    slices.push({
        blockStart: currentStart,
        blockEnd: blockHeights.length - 1,
        usedHeight: isLastFirstPage ? currentUsed : currentUsed + continuationHeaderHeight,
        isContinuation: !isLastFirstPage
    });

    const totalSlices = slices.length;
    return slices.map((slice, idx) => ({
        ...slice,
        sliceIndex: idx,
        totalSlices
    }));
}
