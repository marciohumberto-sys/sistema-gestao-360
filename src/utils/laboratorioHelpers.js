export const ATTENDANCE_ORIGINS = [
    { value: 'CASA DA MULHER', label: 'CASA DA MULHER' },
    { value: 'CENTRAL', label: 'CENTRAL' },
    { value: 'DOMICILIAR', label: 'DOMICILIAR' },
    { value: 'SAD', label: 'SAD' },
    { value: 'UNIDADE_MISTA', label: 'UMSJ' },
    { value: 'UPA', label: 'UPA' },
    { value: 'URGENCIA', label: 'URGÊNCIA' },
];

export const POSTOS_UNIDADES = [
    { value: 'ENCRUZILHADA', label: 'ENCRUZILHADA' },
    { value: 'SANTO AMARO', label: 'SANTO AMARO' },
    { value: 'SÃO PEDRO I', label: 'SÃO PEDRO I' },
    { value: 'SÃO PEDRO II', label: 'SÃO PEDRO II' },
    { value: 'SAPUCARANA', label: 'SAPUCARANA' },
    { value: 'REMÉDIOS', label: 'REMÉDIOS' },
    { value: 'BOAS NOVAS', label: 'BOAS NOVAS' },
    { value: 'SERRA NEGRA', label: 'SERRA NEGRA' },
    { value: 'GAMELEIRA', label: 'GAMELEIRA' },
    { value: 'RETIRO', label: 'RETIRO' },
    { value: 'POÇO VERDE', label: 'POÇO VERDE' },
    { value: 'CRUZEIRO', label: 'CRUZEIRO' },
    { value: 'GUARIBAS', label: 'GUARIBAS' },
    { value: 'FREI CANECA', label: 'FREI CANECA' },
    { value: 'SANTANA', label: 'SANTANA' },
    { value: 'COHAB', label: 'COHAB' },
    { value: 'RESIDENCIAL', label: 'RESIDENCIAL' },
    { value: 'SÃO SEBASTIÃO', label: 'SÃO SEBASTIÃO' },
    { value: 'SALGADO', label: 'SALGADO' },
    { value: 'SÃO RAFAEL', label: 'SÃO RAFAEL' },
    { value: 'SANTO ANTÔNIO', label: 'SANTO ANTÔNIO' },
    { value: 'CAJAZEIRAS', label: 'CAJAZEIRAS' },
    { value: 'AREIAS', label: 'AREIAS' },
    { value: 'ROSÁRIO', label: 'ROSÁRIO' },
    { value: 'SÃO JOSÉ', label: 'SÃO JOSÉ' }
];

export const POSTOS_UNIDADES_ORDENADOS = [...POSTOS_UNIDADES].sort((a, b) => 
    a.label.localeCompare(b.label, 'pt-BR', { sensitivity: 'base' })
);

export const TODAS_ORIGENS = [...ATTENDANCE_ORIGINS, ...POSTOS_UNIDADES_ORDENADOS];

export const normalizeString = (str) => {
    if (!str) return '';
    return str.toString().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
};

const ATTENDANCE_ORIGIN_LABELS = {
    'CASA DA MULHER': 'CASA DA MULHER',
    UPA: 'UPA',
    UNIDADE_MISTA: 'UMSJ',
    SAD: 'SAD',
    DOMICILIAR: 'DOMICILIAR',
    URGENCIA: 'URGÊNCIA',
    CENTRAL: 'CENTRAL',
};

export function formatAttendanceOrigin(value) {
    if (!value) return '---';
    return ATTENDANCE_ORIGIN_LABELS[value] || value;
}

export const HEMO_INTEGER_COUNT_CODES = new Set([
  'LEUCOCITOS',
  'PLAQUETAS'
]);

export function normalizeIntegerCountInput(rawValue) {
    if (rawValue === null || rawValue === undefined || rawValue === '') return null;
    const str = String(rawValue).trim();
    if (str === '') return null;
    
    // Accept only pure digits or valid pt-BR thousand grouping
    if (!/^\d+$|^\d{1,3}(\.\d{3})+$/.test(str)) {
        return null;
    }
    
    // Remove dots and parse as integer
    const numStr = str.replace(/\./g, '');
    const num = parseInt(numStr, 10);
    
    if (isNaN(num) || !isFinite(num)) return null;
    return num;
}

export const HEMO_MORPHOLOGY_MAP = {
    HNN: 'HEMÁCIAS NORMOCÍTICAS E NORMOCRÔMICAS.',
    LMC: 'LEUCÓCITOS MORFOLOGICAMENTE CONSERVADOS.',
    PMN: 'PLAQUETAS MORFOLOGICAMENTE NORMAIS.'
};

export function isHemoExam(examCode) {
    return String(examCode || '').trim().toUpperCase() === 'HEMO';
}

export function isHemoMorphologyParameter(parameterCode, parameterName) {
    const rawCode = String(parameterCode || '').trim().toUpperCase();
    const MORPHOLOGY_CODES = new Set([
        'OBSERVACOES_ERITROGRAMA',
        'OBS_ERITROGRAMA',
        'SERIE_ERITROCITARIA',
        'S_ERITROCITARIA',
        'SERIE_LEUCOCITARIA',
        'S_LEUCOCITARIA',
        'SERIE_PLAQUETARIA',
        'S_PLAQUETARIA',
        'OBS_MORFOLOGICAS',
        'OBSERVACOES_MORFOLOGICAS',
        'OBS_MORFOLOGIA',
        'MORFOLOGIA'
    ]);

    if (MORPHOLOGY_CODES.has(rawCode)) {
        return true;
    }

    if (parameterName) {
        const normalizedName = String(parameterName)
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .trim()
            .toUpperCase()
            .replace(/\s+/g, ' ');

        const MORPHOLOGY_NAMES = new Set([
            'OBSERVACOES MORFOLOGICAS',
            'OBSERVACAO MORFOLOGICA',
            'OBSERVACOES DO ERITROGRAMA',
            'OBSERVACOES ERITROGRAMA',
            'SERIE ERITROCITARIA',
            'SERIE LEUCOCITARIA',
            'SERIE PLAQUETARIA'
        ]);

        if (MORPHOLOGY_NAMES.has(normalizedName)) {
            return true;
        }
    }

    return false;
}

export function expandHemogramaMorphologyAbbreviations(value) {
    if (value === null || value === undefined) return '';
    const rawStr = String(value);
    if (!rawStr.trim()) return rawStr;

    // Se não contém nenhuma das siglas como token inteiro, retorna o texto original intacto
    if (!/\b(HNN|LMC|PMN)\b/i.test(rawStr)) {
        return rawStr;
    }

    // Dividir inicialmente por quebras de linha e/ou ponto-e-vírgula
    const majorChunks = rawStr.split(/[\r\n;]+/);
    const resultLines = [];

    for (const majorChunk of majorChunks) {
        const trimmedMajor = majorChunk.trim();
        if (!trimmedMajor) continue;

        // Se o bloco contém sigla e vírgula, dividimos por vírgula para processar múltiplos itens
        if (/\b(HNN|LMC|PMN)\b/i.test(trimmedMajor) && trimmedMajor.includes(',')) {
            const subParts = trimmedMajor.split(',');
            for (const subPart of subParts) {
                const trimmedSub = subPart.trim();
                if (!trimmedSub) continue;

                const cleanToken = trimmedSub.toUpperCase().replace(/^[.\s:;,-]+|[.\s:;,-]+$/g, '');
                if (HEMO_MORPHOLOGY_MAP[cleanToken]) {
                    resultLines.push(HEMO_MORPHOLOGY_MAP[cleanToken]);
                } else if (/\b(HNN|LMC|PMN)\b/i.test(trimmedSub)) {
                    let expanded = trimmedSub;
                    for (const [abbr, expansion] of Object.entries(HEMO_MORPHOLOGY_MAP)) {
                        const regex = new RegExp(`\\b${abbr}\\b`, 'gi');
                        expanded = expanded.replace(regex, expansion);
                    }
                    resultLines.push(expanded.trim());
                } else {
                    resultLines.push(trimmedSub);
                }
            }
        } else {
            const cleanToken = trimmedMajor.toUpperCase().replace(/^[.\s:;,-]+|[.\s:;,-]+$/g, '');
            if (HEMO_MORPHOLOGY_MAP[cleanToken]) {
                resultLines.push(HEMO_MORPHOLOGY_MAP[cleanToken]);
            } else if (/\b(HNN|LMC|PMN)\b/i.test(trimmedMajor)) {
                let expanded = trimmedMajor;
                for (const [abbr, expansion] of Object.entries(HEMO_MORPHOLOGY_MAP)) {
                    const regex = new RegExp(`\\b${abbr}\\b`, 'gi');
                    expanded = expanded.replace(regex, expansion);
                }
                resultLines.push(expanded.trim());
            } else {
                resultLines.push(trimmedMajor);
            }
        }
    }

    return resultLines.join('\n');
}

export const formatLabValue = (code, resultType, numericValue, textValue, examCode = null, parameterName = null) => {
    if (resultType === 'TEXTO' || (numericValue === null && textValue)) {
        if (!textValue) return 'Não informado';
        if (isHemoExam(examCode) && isHemoMorphologyParameter(code, parameterName)) {
            return expandHemogramaMorphologyAbbreviations(textValue);
        }
        return textValue;
    }
    if (numericValue === null || numericValue === undefined) return 'Não informado';
    
    const uppercaseCode = String(code || '').toUpperCase();
    if (HEMO_INTEGER_COUNT_CODES.has(uppercaseCode)) {
        return String(numericValue).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
    }
    
    // Convert dot to comma for standard decimal parameters
    return String(numericValue).replace('.', ',');
};

export const isLabValueEmpty = (value) => {
    if (value === null || value === undefined) {
        return true;
    }
    if (typeof value === 'string') {
        return value.trim() === '';
    }
    return false;
};

export function normalizeLabNumericInput(value) {
    if (value === null || value === undefined || value === '') return null;
    let str = String(value).trim().replace(/\s/g, '');
    if (str === '') return null;
    
    // Check if valid format: optional minus, digits, optional single comma or dot, optional digits
    if (!/^-?\d+([.,]\d+)?$/.test(str)) {
        return null;
    }
    
    str = str.replace(',', '.');
    const num = Number(str);
    if (isNaN(num) || !isFinite(num)) return null;
    return num;
}

export function parseHemoNumber(valueStr, parameterCode) {
    if (valueStr === null || valueStr === undefined) return NaN;
    let str = String(valueStr).trim();
    
    str = str.replace(/(?:milhões\/mm³|milhões\/mm3|milhões|unidade\s*real|\/mm³|\/mm3|mm³|mm3|%|pg|fL|g\/dL)/gi, '');
    
    if (/[<>≤≥a-zA-Z]/.test(str)) {
       str = str.replace(/[a-zA-Z<>≤≥\s]/g, ''); 
    } else {
       str = str.replace(/[a-zA-Z\s]/g, ''); 
    }
    if (str === '') return NaN;

    const normalizedCode = String(parameterCode ?? '').trim().toUpperCase();

    if (HEMO_INTEGER_COUNT_CODES.has(normalizedCode)) {
        if (str.includes(',')) return NaN;
        return parseInt(str.replace(/\./g, ''), 10);
    }

    if (str.includes(',')) return parseFloat(str.replace(/\./g, '').replace(',', '.'));
    if (/^-?\d{1,3}(\.\d{3})+$/.test(str)) return parseFloat(str.replace(/\./g, ''));
    return parseFloat(str);
}

export function formatHemoResultValue(valueStr, parameterCode, parameterName = null) {
    if (valueStr === null || valueStr === undefined || valueStr === '') return '';
    let str = String(valueStr).trim();
    if (str === '') return '';

    if (isHemoMorphologyParameter(parameterCode, parameterName)) {
        return expandHemogramaMorphologyAbbreviations(str);
    }

    if (HEMO_INTEGER_COUNT_CODES.has(parameterCode)) {
        const num = parseInt(str.replace(/[\.,]/g, ''), 10);
        if (!isNaN(num)) return new Intl.NumberFormat('pt-BR').format(num);
    } else {
        if (!isNaN(parseFloat(str.replace(',', '.')))) {
            return str.replace('.', ',');
        }
    }
    return str;
}

export function formatHemoReferenceText(refStr, parameterCode, stripUnits = true) {
    if (!refStr) return '';
    let formatted = refStr;
    formatted = formatted.replace(/\b(\d+(?:[\.,]\d+)?)\b/g, (match) => {
        if (HEMO_INTEGER_COUNT_CODES.has(parameterCode)) {
            const num = parseInt(match.replace(/[\.,]/g, ''), 10);
            if (!isNaN(num)) return new Intl.NumberFormat('pt-BR').format(num);
        } else {
            return match.replace('.', ',');
        }
        return match;
    });
    formatted = formatted.replace(/\s+-\s+/g, ' – ');
    
    if (stripUnits) {
        formatted = formatted.replace(/(?:milhões\/mm³|milhões\/mm3|milhões|unidade\s*real|\/mm³|\/mm3|mm³|mm3|%|pg|fL|g\/dL)/gi, '').trim();
    }
    return formatted;
}

export function resolveHemoReference(parameterCode, referenceText, patientAgeDays, patientSexGroup) {
    if (!referenceText) return { text: "Referência não determinada", valid: false };
    if (referenceText.toLowerCase().includes('campo livre')) return { text: "Sem valor de referência numérico", valid: false, isText: true };

    const lines = referenceText.split(/\r?\n/).map(l => l.trim()).filter(l => l);
    
    let relativeVal = null;
    let absoluteVal = null;
    let fixedMatched = false;
    
    if (lines.length >= 2) {
        if (lines[0].toLowerCase().includes('valor relativo') && lines[1].toLowerCase().includes('valor absoluto')) {
            relativeVal = lines[0].substring(lines[0].indexOf(':') + 1).trim();
            absoluteVal = lines[1].substring(lines[1].indexOf(':') + 1).trim();
            fixedMatched = true;
        }
    }
    
    if (fixedMatched) {
        const relNum = parseHemoNumber(relativeVal, parameterCode);
        const absNum = parseHemoNumber(absoluteVal, parameterCode);
        return {
            text: `${lines[0]} | ${lines[1]}`,
            displayLines: [
                { text: `Valor relativo: ${formatHemoReferenceText(relativeVal, parameterCode)}`, highlight: false },
                { text: `Valor absoluto: ${formatHemoReferenceText(absoluteVal, parameterCode)}`, highlight: false }
            ],
            valid: !isNaN(relNum) && !isNaN(absNum),
            relMin: relNum, relMax: relNum,
            absMin: absNum, absMax: absNum,
            isFixed: true,
            isText: false
        };
    }

    let matchedLine = null;
    let ageIdx = -1;

    for (let i = 0; i < lines.length; i++) {
        const lower = lines[i].toLowerCase();
        let matches = false;
        
        if (lower.startsWith('recém-nascido') || lower.startsWith('recem-nascido')) {
            if (patientAgeDays <= 89) matches = true; 
        } else if (lower.startsWith('3 meses a 1 ano')) {
            if (patientAgeDays >= 90 && patientAgeDays <= 729) matches = true; 
        } else if (lower.startsWith('2 a 4 anos')) {
            if (patientAgeDays >= 730 && patientAgeDays <= 1824) matches = true; 
        } else if (lower.startsWith('5 a 11 anos')) {
            if (patientAgeDays >= 1825 && patientAgeDays <= 4744) matches = true; 
        } else if (lower.startsWith('13 a 18 anos')) {
            if (patientAgeDays >= 4745 && patientAgeDays <= 6934) matches = true; 
        } else if (lower.startsWith('maiores de 18 anos') || lower.startsWith('adultos')) {
            if (patientAgeDays >= 6935) matches = true;
        }

        if (matches) {
            matchedLine = lines[i];
            ageIdx = i;
            break;
        }
    }

    if (!matchedLine) {
        if (lines.length === 1 && !lines[0].includes('anos') && !lines[0].includes('nascido')) {
            matchedLine = lines[0];
        } else {
            return { text: "Referência não determinada", valid: false, isText: false };
        }
    }

    let finalRefStr = matchedLine.substring(matchedLine.indexOf(':') + 1).trim();
    let displayLines = null;
    
    if (ageIdx !== -1 && finalRefStr === '') {
        let genderMatched = false;
        let maleStr = '';
        let femaleStr = '';
        for (let j = ageIdx + 1; j < lines.length; j++) {
            const gLine = lines[j];
            if (gLine.toLowerCase().startsWith('homens:')) {
                maleStr = gLine.substring(gLine.indexOf(':') + 1).trim();
            } else if (gLine.toLowerCase().startsWith('mulheres:')) {
                femaleStr = gLine.substring(gLine.indexOf(':') + 1).trim();
            } else if (gLine === '' || gLine.toLowerCase().startsWith('homens:') || gLine.toLowerCase().startsWith('mulheres:')) {
                continue;
            } else {
                break;
            }
        }
        
        if (maleStr && femaleStr) {
            displayLines = [
                { text: formatHemoReferenceText(maleStr, parameterCode), highlight: patientSexGroup === 'MALE', isMale: true },
                { text: formatHemoReferenceText(femaleStr, parameterCode), highlight: patientSexGroup === 'FEMALE', isFemale: true }
            ];
        }
        
        if (patientSexGroup === 'MALE' && maleStr) {
            finalRefStr = maleStr;
            genderMatched = true;
        } else if (patientSexGroup === 'FEMALE' && femaleStr) {
            finalRefStr = femaleStr;
            genderMatched = true;
        }
        
        if (!genderMatched) return { text: "Referência não determinada", valid: false, reason: "Sexo ausente", isText: false };
    }

    if (!finalRefStr) return { text: "Referência não determinada", valid: false, isText: false };

    const parts = finalRefStr.split('|');
    const parseRange = (str) => {
        const p = str.split('-');
        if (p.length >= 2) return { min: parseHemoNumber(p[0], parameterCode), max: parseHemoNumber(p[1], parameterCode), str: str.trim() };
        if (p.length === 1) {
            const v = parseHemoNumber(p[0], parameterCode);
            if (!isNaN(v)) return { min: v, max: v, str: str.trim() };
        }
        return null;
    };

    if (parts.length === 2) {
        const relR = parseRange(parts[0]);
        const absR = parseRange(parts[1]);
        if (relR && absR) {
            return {
                text: finalRefStr,
                displayLines: displayLines || [
                    { text: formatHemoReferenceText(parts[0].trim(), parameterCode), highlight: false, isRel: true },
                    { text: formatHemoReferenceText(parts[1].trim(), parameterCode), highlight: false, isAbs: true }
                ],
                valid: true,
                relMin: relR.min, relMax: relR.max,
                absMin: absR.min, absMax: absR.max,
                isFixed: (relR.min === relR.max) || (absR.min === absR.max),
                isText: false
            };
        }
    } else {
        const r = parseRange(finalRefStr);
        if (r) {
            return {
                text: finalRefStr,
                displayLines: displayLines || [
                    { text: formatHemoReferenceText(finalRefStr, parameterCode), highlight: false, isSingle: true }
                ],
                valid: true,
                relMin: r.min, relMax: r.max,
                absMin: null, absMax: null,
                isFixed: r.min === r.max,
                isText: false
            };
        }
    }
    
    return { text: finalRefStr, valid: false, isText: false };
}

/**
 * Formata um valor TIMESTAMPTZ (ex: created_at) no fuso America/Recife.
 * Retorna no padrão 'DD/MM/YYYY às HH:MMh'.
 */
export function formatDateTimeRecife(value) {
    if (!value) return '--';

    try {
        const parts = new Intl.DateTimeFormat('pt-BR', {
            timeZone: 'America/Recife',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: false,
        }).formatToParts(new Date(value));

        const getPart = (type) =>
            parts.find((part) => part.type === type)?.value || '';

        const day = getPart('day');
        const month = getPart('month');
        const year = getPart('year');
        const hour = getPart('hour');
        const minute = getPart('minute');

        if (!day || !month || !year || !hour || !minute) {
            return '--';
        }

        return `${day}/${month}/${year} às ${hour}:${minute}h`;
    } catch {
        return '--';
    }
}

/**
 * Formata um campo DATE (YYYY-MM-DD) diretamente para DD/MM/YYYY sem conversão de fuso.
 */
export function formatDateOnlyBR(value) {
    if (!value) return '--';

    const datePart = String(value).slice(0, 10);
    const [year, month, day] = datePart.split('-');

    if (!year || !month || !day) {
        return '--';
    }

    return `${day}/${month}/${year}`;
}

/**
 * Formata um campo TIME (HH:MM:SS) diretamente para HH:MM sem conversão de fuso.
 */
export function formatTimeOnly(value) {
    if (!value) return '';

    const time = String(value).trim();

    if (!time) return '';

    return time.slice(0, 5);
}

/**
 * Calcula a idade a partir da data de nascimento (YYYY-MM-DD).
 * Se menor que 1 ano, retorna em meses ('0 meses', '1 mês', 'X meses').
 * Se 1 ano ou mais, retorna em anos ('1 ano', 'X anos').
 */
export function calculateAge(birthDateStr) {
    if (!birthDateStr) return '';
    const dateStr = String(birthDateStr).slice(0, 10);
    const parts = dateStr.split('-');
    if (parts.length < 3) return '';
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10);
    const day = parseInt(parts[2], 10);

    if (isNaN(year) || isNaN(month) || isNaN(day)) return '';

    const today = new Date();
    const currentYear = today.getFullYear();
    const currentMonth = today.getMonth() + 1;
    const currentDay = today.getDate();

    if (
        year > currentYear ||
        (year === currentYear && month > currentMonth) ||
        (year === currentYear && month === currentMonth && day > currentDay)
    ) {
        return '';
    }

    let years = currentYear - year;
    let months = currentMonth - month;
    let days = currentDay - day;

    if (days < 0) {
        months--;
    }

    if (months < 0) {
        years--;
        months += 12;
    }

    if (years < 0) return '';

    if (years >= 1) {
        return years === 1 ? '1 ano' : `${years} anos`;
    }

    if (months <= 0) {
        return '0 meses';
    }
    if (months === 1) {
        return '1 mês';
    }
    return `${months} meses`;
}

/**
 * Expande atalho de observação 'RC' (case-insensitive, trim) para 'Repetido e confirmado'.
 */
export function expandRcText(text) {
    if (typeof text !== 'string') return text;
    if (text.trim().toUpperCase() === 'RC') {
        return 'Repetido e confirmado';
    }
    return text;
}

export const ERITROGRAMA_CODES = new Set([
    'HEMACIAS', 'HEMOGLOBINA', 'HEMATOCRITO', 'HCM', 'VCM', 'CHCM', 'RDW'
]);

export function isEritrogramaParameter(code) {
    if (!code) return false;
    return ERITROGRAMA_CODES.has(String(code).trim().toUpperCase());
}

export function formatEritrogramaDecimal(value) {
    if (value === null || value === undefined || value === '') return value;
    const str = String(value).trim().replace(',', '.');
    if (str === '') return value;
    const num = parseFloat(str);
    if (isNaN(num) || !isFinite(num)) return value;
    return num.toFixed(2).replace('.', ',');
}

/**
 * Identifica se um parâmetro de determinado exame é calculado automaticamente.
 */
export function isCalculatedParameter(examCode, paramCode) {
    const exam = String(examCode || '').trim().toUpperCase();
    const code = String(paramCode || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '');
    
    if (exam === 'HEMO') {
        return code === 'HCM' || code === 'VCM' || code === 'CHCM';
    }
    if (exam === 'BIL') {
        return code === 'BILIRRUBINA_INDIRETA' || code === 'BILIRRUBINA_IND';
    }
    return false;
}

/**
 * Converte string ou número para float no contexto do exame de Bilirrubina.
 */
export function parseBilNumber(val) {
    if (val === null || val === undefined || val === '') return null;
    const str = String(val).trim().replace(',', '.');
    if (str === '') return null;
    const num = parseFloat(str);
    return isNaN(num) || !isFinite(num) ? null : num;
}

/**
 * Aplica os cálculos automáticos do Hemograma Completo (VCM, HCM, CHCM).
 * Compatível tanto com formState em formato de objeto ({ [paramId]: paramObj })
 * quanto com array de parâmetros ([paramObj1, paramObj2, ...]).
 */
export function applyHemoCalculations(formState) {
    if (!formState) return formState;
    const isArray = Array.isArray(formState);
    const next = isArray ? [...formState] : { ...formState };
    
    const paramsByCode = {};
    const paramKeysByCode = {};
    
    if (isArray) {
        next.forEach((p, idx) => {
            const code = String(p.parameter_code || p.code || '').toUpperCase().replace(/[^A-Z0-9_]/g, '');
            paramsByCode[code] = p;
            paramKeysByCode[code] = idx;
        });
    } else {
        Object.entries(next).forEach(([key, p]) => {
            const code = String(p.parameter_code || p.code || '').toUpperCase().replace(/[^A-Z0-9_]/g, '');
            paramsByCode[code] = p;
            paramKeysByCode[code] = key;
        });
    }
    
    const hema = paramsByCode['HEMACIAS'];
    const hemo = paramsByCode['HEMOGLOBINA'];
    const hemt = paramsByCode['HEMATOCRITO'];
    
    const vcmKey = paramKeysByCode['VCM'];
    const hcmKey = paramKeysByCode['HCM'];
    const chcmKey = paramKeysByCode['CHCM'];
    
    if (vcmKey !== undefined || hcmKey !== undefined || chcmKey !== undefined) {
        const parseNum = (val) => {
            if (val === null || val === undefined || val === '') return null;
            const parsed = parseHemoNumber(val);
            return parsed !== null && !isNaN(parsed) ? parsed : null;
        };
        
        const valHema = parseNum(hema?.value_numeric);
        const valHemo = parseNum(hemo?.value_numeric);
        const valHemt = parseNum(hemt?.value_numeric);
        
        const formatResult = (val) => {
            if (val === null || val === undefined || isNaN(val) || !isFinite(val)) return '';
            return formatEritrogramaDecimal(val);
        };
        
        if (vcmKey !== undefined) {
            let vcmVal = null;
            if (valHemt !== null && valHema !== null && valHema !== 0) {
                vcmVal = (valHemt / valHema) * 10;
            }
            next[vcmKey] = {
                ...next[vcmKey],
                value_numeric: vcmVal !== null ? formatResult(vcmVal) : ''
            };
        }
        
        if (hcmKey !== undefined) {
            let hcmVal = null;
            if (valHemo !== null && valHema !== null && valHema !== 0) {
                hcmVal = (valHemo / valHema) * 10;
            }
            next[hcmKey] = {
                ...next[hcmKey],
                value_numeric: hcmVal !== null ? formatResult(hcmVal) : ''
            };
        }
        
        if (chcmKey !== undefined) {
            let chcmVal = null;
            if (valHemo !== null && valHemt !== null && valHemt !== 0) {
                chcmVal = (valHemo / valHemt) * 100;
            }
            next[chcmKey] = {
                ...next[chcmKey],
                value_numeric: chcmVal !== null ? formatResult(chcmVal) : ''
            };
        }
    }
    
    return next;
}

/**
 * Aplica os cálculos automáticos do exame Bilirrubina (Bilirrubina Indireta).
 * Compatível tanto com formState em formato de objeto quanto com array.
 */
export function applyBilCalculations(formState) {
    if (!formState) return formState;
    const isArray = Array.isArray(formState);
    const next = isArray ? [...formState] : { ...formState };
    
    const paramsByCode = {};
    const paramKeysByCode = {};
    
    if (isArray) {
        next.forEach((p, idx) => {
            const code = String(p.parameter_code || p.code || '').toUpperCase().replace(/[^A-Z0-9_]/g, '');
            paramsByCode[code] = p;
            paramKeysByCode[code] = idx;
        });
    } else {
        Object.entries(next).forEach(([key, p]) => {
            const code = String(p.parameter_code || p.code || '').toUpperCase().replace(/[^A-Z0-9_]/g, '');
            paramsByCode[code] = p;
            paramKeysByCode[code] = key;
        });
    }
    
    const totalParam = paramsByCode['BILIRRUBINA_TOTAL'];
    const diretaParam = paramsByCode['BILIRRUBINA_DIRETA'];
    const indiretaKey = paramKeysByCode['BILIRRUBINA_INDIRETA'] !== undefined
        ? paramKeysByCode['BILIRRUBINA_INDIRETA']
        : paramKeysByCode['BILIRRUBINA_IND'];
    
    if (indiretaKey !== undefined) {
        const valTotal = parseBilNumber(totalParam?.value_numeric);
        const valDireta = parseBilNumber(diretaParam?.value_numeric);
        
        let calculatedIndireta = '';
        if (valTotal !== null && valDireta !== null) {
            if (valDireta <= valTotal) {
                const diff = Math.round((valTotal - valDireta + Number.EPSILON) * 100) / 100;
                calculatedIndireta = String(diff).replace('.', ',');
            }
        }
        
        next[indiretaKey] = {
            ...next[indiretaKey],
            value_numeric: calculatedIndireta
        };
    }
    
    return next;
}

/**
 * Aplica os cálculos automáticos apropriados para o exame indicado.
 */
export function applyExamCalculations(examCode, formState) {
    const code = String(examCode || '').trim().toUpperCase();
    if (code === 'HEMO') {
        return applyHemoCalculations(formState);
    }
    if (code === 'BIL') {
        return applyBilCalculations(formState);
    }
    return formState;
}

/**
 * Extrai ano e sequência numérica de um protocolo (completo LAB-YYYY-NNNN ou abreviado YYYY-NNNN).
 * Retorna null caso o valor não siga o padrão de protocolo anual.
 */
function parseStructuredProtocolParts(protocolValue) {
    if (protocolValue === null || protocolValue === undefined) return null;
    const trimmed = String(protocolValue).trim();
    if (!trimmed) return null;

    const match = trimmed.match(/^(?:LAB-)?(\d{4})-(\d+)$/i);
    if (!match) return null;

    const yearStr = match[1];
    const seqRaw = match[2];
    const year = Number(yearStr);
    const sequence = Number(seqRaw);

    if (!Number.isSafeInteger(year) || !Number.isSafeInteger(sequence)) {
        return null;
    }

    const paddedSeq = seqRaw.length < 4 ? seqRaw.padStart(4, '0') : seqRaw;

    return {
        year,
        yearStr,
        sequence,
        sequenceRaw: seqRaw,
        paddedSequence: paddedSeq,
        canonicalProtocol: `LAB-${yearStr}-${paddedSeq}`,
        displayProtocol: `${yearStr}-${seqRaw}`
    };
}

/**
 * Formata visualmente o protocolo do atendimento no padrão preferencial YYYY-NNNN (ex.: LAB-2026-5513 -> 2026-5513),
 * preservando zeros à esquerda e sequências acima de 9999. Nunca utiliza código do paciente como fallback.
 */
export function formatProtocolDisplay(protocolNumber, fallback = '---') {
    if (protocolNumber === null || protocolNumber === undefined) return fallback;
    const trimmed = String(protocolNumber).trim();
    if (!trimmed) return fallback;

    const parsed = parseStructuredProtocolParts(trimmed);
    if (parsed) {
        return `${parsed.yearStr}-${parsed.sequenceRaw}`;
    }

    return trimmed.replace(/^LAB-/i, '') || fallback;
}

/**
 * Interpreta uma referência operacional digitada pelo usuário sem presumir silenciosamente
 * se uma entrada puramente numérica é protocolo ou código de paciente.
 */
export function parseOperationalReference(rawInput) {
    if (rawInput === null || rawInput === undefined) {
        return {
            kind: 'EMPTY',
            isAmbiguous: false,
            raw: '',
            protocolCandidates: [],
            protocolSuffixes: [],
            patientCodeCandidate: null
        };
    }

    const raw = String(rawInput);
    const trimmed = raw.trim();

    if (!trimmed) {
        return {
            kind: 'EMPTY',
            isAmbiguous: false,
            raw,
            protocolCandidates: [],
            protocolSuffixes: [],
            patientCodeCandidate: null
        };
    }

    const fullMatch = trimmed.match(/^LAB-(\d{4})-(\d+)$/i);
    if (fullMatch) {
        const yearStr = fullMatch[1];
        const seqRaw = fullMatch[2];
        const paddedSeq = seqRaw.length < 4 ? seqRaw.padStart(4, '0') : seqRaw;
        const canonical = `LAB-${yearStr}-${paddedSeq}`;
        const exactUpper = `LAB-${yearStr}-${seqRaw}`;
        const candidates = Array.from(new Set([canonical, exactUpper]));

        return {
            kind: 'FULL_PROTOCOL',
            isAmbiguous: false,
            raw,
            year: Number(yearStr),
            sequence: Number(seqRaw),
            sequenceRaw: seqRaw,
            canonicalProtocol: canonical,
            displayProtocol: `${yearStr}-${paddedSeq}`,
            protocolCandidates: candidates,
            protocolSuffixes: [],
            patientCodeCandidate: null
        };
    }

    const shortMatch = trimmed.match(/^(\d{4})-(\d+)$/);
    if (shortMatch) {
        const yearStr = shortMatch[1];
        const seqRaw = shortMatch[2];
        const paddedSeq = seqRaw.length < 4 ? seqRaw.padStart(4, '0') : seqRaw;
        const canonical = `LAB-${yearStr}-${paddedSeq}`;
        const exactUpper = `LAB-${yearStr}-${seqRaw}`;
        const candidates = Array.from(new Set([canonical, exactUpper]));

        return {
            kind: 'SHORT_PROTOCOL',
            isAmbiguous: false,
            raw,
            year: Number(yearStr),
            sequence: Number(seqRaw),
            sequenceRaw: seqRaw,
            canonicalProtocol: canonical,
            displayProtocol: `${yearStr}-${paddedSeq}`,
            protocolCandidates: candidates,
            protocolSuffixes: [],
            patientCodeCandidate: null
        };
    }

    const digitsMatch = trimmed.match(/^(\d+)$/);
    if (digitsMatch) {
        const digits = digitsMatch[1];
        const paddedSuffix = digits.length < 4 ? digits.padStart(4, '0') : digits;
        const suffixes = Array.from(new Set([paddedSuffix, digits]));

        return {
            kind: 'NUMERIC_AMBIGUOUS',
            isAmbiguous: true,
            raw,
            digits,
            sequence: Number(digits),
            protocolCandidates: [],
            protocolSuffixes: suffixes,
            patientCodeCandidate: digits
        };
    }

    return {
        kind: 'OTHER',
        isAmbiguous: false,
        raw,
        normalized: trimmed,
        protocolCandidates: [],
        protocolSuffixes: [],
        patientCodeCandidate: null
    };
}

/**
 * Compara numericamente dois protocolos por (ano ASC, sequência ASC),
 * suportando formatos completos/abreviados, zeros à esquerda e sequências > 9999.
 */
export function compareProtocolNumbers(protocolA, protocolB) {
    const parsedA = parseStructuredProtocolParts(protocolA);
    const parsedB = parseStructuredProtocolParts(protocolB);

    if (parsedA && parsedB) {
        if (parsedA.year !== parsedB.year) {
            return parsedA.year - parsedB.year;
        }
        return parsedA.sequence - parsedB.sequence;
    }

    if (parsedA && !parsedB) return -1;
    if (!parsedA && parsedB) return 1;

    const strA = protocolA === null || protocolA === undefined ? '' : String(protocolA).trim();
    const strB = protocolB === null || protocolB === undefined ? '' : String(protocolB).trim();
    if (!strA && !strB) return 0;
    if (strA && !strB) return -1;
    if (!strA && strB) return 1;

    return strA.localeCompare(strB, undefined, { numeric: true, sensitivity: 'base' });
}

/**
 * Sanitiza um trecho de identificador para uso seguro em nomes de arquivos,
 * preservando letras, dígitos (inclusive zeros à esquerda e >9999), hífen e underscore.
 */
function sanitizeZipIdentifierPart(value) {
    if (value === null || value === undefined) return '';
    return String(value)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/-{2,}/g, '-')
        .replace(/^[-_]+|[-_]+$/g, '');
}

/**
 * Constrói o nome único e seguro de um PDF a ser incluído em um pacote ZIP de laudos,
 * utilizando o protocolo do atendimento como referência principal (ex.: laudo_2026-5473.pdf),
 * tratando protocolos ausentes com identificador único e prevenindo qualquer sobrescrita.
 */
export function buildZipPdfFileName({
    protocolo = null,
    attendanceId = null,
    resultId = null,
    examCode = null,
    usedFileNames = null,
    fallbackIndex = 1
} = {}) {
    const formattedProto = formatProtocolDisplay(protocolo, '');
    const safeProto = sanitizeZipIdentifierPart(formattedProto);
    const safeExamCode = sanitizeZipIdentifierPart(examCode);
    const safeUniqueId = sanitizeZipIdentifierPart(attendanceId || resultId);

    let baseStem;
    if (safeProto) {
        baseStem = safeExamCode ? `laudo_${safeProto}_${safeExamCode}` : `laudo_${safeProto}`;
    } else {
        const fallbackToken = safeUniqueId || `item-${fallbackIndex}`;
        baseStem = safeExamCode
            ? `laudo_atendimento_${fallbackToken}_${safeExamCode}`
            : `laudo_atendimento_${fallbackToken}`;
    }

    let finalName = `${baseStem}.pdf`;

    if (usedFileNames instanceof Set) {
        if (usedFileNames.has(finalName.toLowerCase())) {
            if (safeUniqueId && !baseStem.toLowerCase().endsWith(safeUniqueId.toLowerCase())) {
                const candidateWithId = `${baseStem}_${safeUniqueId}.pdf`;
                if (!usedFileNames.has(candidateWithId.toLowerCase())) {
                    finalName = candidateWithId;
                }
            }

            let counter = 2;
            while (usedFileNames.has(finalName.toLowerCase())) {
                finalName = safeUniqueId && !baseStem.toLowerCase().endsWith(safeUniqueId.toLowerCase())
                    ? `${baseStem}_${safeUniqueId}_${counter}.pdf`
                    : `${baseStem}_${counter}.pdf`;
                counter += 1;
            }
        }

        usedFileNames.add(finalName.toLowerCase());
    }

    return finalName;
}

export const buildComprovanteAtendimentoHtml = (currentPatientData, attendanceData, examesSolicitados) => {
    const safePatient = currentPatientData || {};
    const safeAttendance = attendanceData || {};
    const safeExams = Array.isArray(examesSolicitados) ? examesSolicitados : [];

    const formatDataBR = (dataString) => {
        if (!dataString) return '';
        const cleanDate = String(dataString).slice(0, 10);
        const partes = cleanDate.split('-');
        if (partes.length !== 3) return dataString;
        return `${partes[2]}/${partes[1]}/${partes[0]}`;
    };

    const rawProtocol = safeAttendance.protocol_number ?? safeAttendance.protocolo ?? null;
    const protocolDisplay = formatProtocolDisplay(rawProtocol, 'Não informado');
    const patientCodeDisplay = safePatient.code ? String(safePatient.code).trim() : '---';

    const patientAge = calculateAge(safePatient.birth_date);

    let docName = safeAttendance.requesting_doctor ? safeAttendance.requesting_doctor.toUpperCase() : '0000 - NÃO INFORMADO';
    if (safeAttendance.requesting_doctor && safeAttendance.requesting_doctor_crm) {
        docName += ` | CRM: ${safeAttendance.requesting_doctor_crm}`;
    }

    const obs = safeAttendance.observations ? safeAttendance.observations : '';
    const dataAtend = formatDataBR(safeAttendance.attendance_date);
    const horaAtend = safeAttendance.attendance_time || '';

    let examesHtml = '';
    for (let i = 0; i < safeExams.length; i += 2) {
        const leftIndex = i;
        const rightIndex = i + 1;

        const leftExam = safeExams[leftIndex];
        const rightExam = safeExams[rightIndex];

        const leftNum = String(leftIndex + 1).padStart(2, '0');
        const leftName = leftExam ? leftExam.name : '';

        let rightNum = '';
        let rightName = '';
        if (rightExam) {
            rightNum = String(rightIndex + 1).padStart(2, '0');
            rightName = rightExam.name;
        }

        examesHtml += `
                <tr>
                    <td style="width: 5%; border-right: 1px solid #000; padding: 4px;">${leftNum}</td>
                    <td style="width: 45%; border-right: 1px solid #000; padding: 4px;">${leftName}</td>
                    <td style="width: 5%; border-right: 1px solid #000; padding: 4px;">${rightNum}</td>
                    <td style="width: 45%; padding: 4px;">${rightName}</td>
                </tr>
            `;
    }

    return `
            <!DOCTYPE html>
            <html>
            <head>
                <title>Protocolo de Atendimento</title>
                <style>
                    body { font-family: Arial, sans-serif; font-size: 13px; color: #000; margin: 0; padding: 20px; }
                    .protocol-box { border: 2px solid #000; padding: 15px; width: 100%; max-width: 800px; margin: 0 auto; box-sizing: border-box; }
                    .header-line { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 4px; font-weight: bold; font-size: 14px; }
                    .patient-code-line { font-size: 11.5px; font-weight: normal; color: #222; margin-bottom: 8px; }
                    .info-line { margin-bottom: 6px; }
                    .divider { border-bottom: 1px solid #000; margin: 15px 0; }
                    .result-line { font-weight: bold; margin: 20px 0; font-size: 14px; }
                    table { width: 100%; border-collapse: collapse; border: 1px solid #000; font-size: 12px; margin-bottom: 15px; }
                    th { border: 1px solid #000; text-align: left; padding: 6px; }
                    td { border-bottom: 1px dashed #ccc; padding: 4px; }
                    tr { page-break-inside: avoid; }
                    .obs-box { margin-top: 20px; border: 1px solid #000; padding: 10px; min-height: 50px; }
                    @media print {
                        body { padding: 0; }
                        .protocol-box { border: 2px solid #000; }
                    }
                </style>
            </head>
            <body>
                <div class="protocol-box">
                    <div class="header-line">
                        <span>PROTOCOLO: ${protocolDisplay}</span>
                        <span>${safeAttendance.attendance_origin || '---'}</span>
                    </div>
                    <div class="patient-code-line">Cód. paciente: ${patientCodeDisplay}</div>
                    <div class="info-line">Sr.(a) <strong>${safePatient.full_name || safePatient.name || '---'}</strong></div>
                    <div class="info-line">Convênio: SUS</div>
                    <div class="info-line">Idade: ${patientAge}</div>
                    <div class="info-line">Médico: ${docName}</div>
                    <div class="info-line">Data: ${dataAtend} Hora: ${horaAtend}</div>
                    
                    <div class="divider"></div>
                    
                    <div class="result-line">Resultado: __/__/____ após 15:00 h</div>
                    
                    <table>
                        <thead>
                            <tr>
                                <th style="width: 5%;">IT</th>
                                <th style="width: 45%; border-right: 1px solid #000;">EXAME</th>
                                <th style="width: 5%;">IT</th>
                                <th style="width: 45%;">EXAME</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${examesHtml}
                        </tbody>
                    </table>
                    
                    <div class="obs-box">
                        <strong>Obs:</strong> ${obs}
                    </div>
                </div>
            </body>
            </html>
        `;
};

export const gerarEImprimirProtocolo = (currentPatientData, attendanceData, examesSolicitados) => {
    return new Promise((resolve) => {
        const iframe = document.createElement('iframe');
        iframe.style.display = 'none';
        document.body.appendChild(iframe);

        const html = buildComprovanteAtendimentoHtml(currentPatientData, attendanceData, examesSolicitados);

        const doc = iframe.contentWindow.document;
        doc.open();
        doc.write(html);
        doc.close();

        iframe.contentWindow.focus();
        setTimeout(() => {
            try {
                iframe.contentWindow.print();
            } catch (e) {
                console.error('Erro ao imprimir protocolo:', e);
            }
            
            setTimeout(() => {
                try { document.body.removeChild(iframe); } catch(e){}
                resolve();
            } , 500);
        }, 250);
    });
};
