import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
    History,
    RefreshCw,
    Loader2,
    AlertCircle,
    CheckCircle2,
    Clock,
    XCircle,
    Inbox,
    Info,
    X
} from 'lucide-react';
import { laboratorioRecoletasService } from '../../services/api/laboratorioRecoletas.service';
import { formatProtocolDisplay } from '../../utils/laboratorioHelpers';

export const isRecoletaHistoryEnabled = () =>
    import.meta.env.VITE_LAB_RECOLETA_ENABLED === 'true';

const HISTORY_PAGE_SIZE = 50;
const MAX_HISTORY_PAGES = 100;

function normalizeHistoryItem(rawItem) {
    if (!rawItem || typeof rawItem !== 'object') return null;

    const recollectionId =
        rawItem.recollection_id !== undefined && rawItem.recollection_id !== null
            ? rawItem.recollection_id
            : (rawItem.id ?? null);

    const hasCollectionVersion =
        Object.prototype.hasOwnProperty.call(rawItem, 'collection_version') &&
        rawItem.collection_version !== undefined;

    const normalized = {
        ...rawItem,
        id: rawItem.id ?? recollectionId,
        recollection_id: recollectionId
    };

    if (hasCollectionVersion) {
        normalized.collection_version = rawItem.collection_version;
    } else {
        delete normalized.collection_version;
    }

    return normalized;
}

function parseHistoryPageResponse(rawResponse, requestedOffset) {
    const container =
        rawResponse &&
        !Array.isArray(rawResponse) &&
        typeof rawResponse === 'object'
            ? rawResponse
            : Array.isArray(rawResponse) &&
              rawResponse.length === 1 &&
              rawResponse[0] &&
              typeof rawResponse[0] === 'object' &&
              (Array.isArray(rawResponse[0].items) ||
                  Object.prototype.hasOwnProperty.call(rawResponse[0], 'hasMore') ||
                  Object.prototype.hasOwnProperty.call(rawResponse[0], 'has_more'))
                ? rawResponse[0]
                : null;

    const rawItems = Array.isArray(container?.items)
        ? container.items
        : Array.isArray(rawResponse)
            ? rawResponse
            : [];

    const items = rawItems.map(normalizeHistoryItem).filter(Boolean);

    const hasMore = Boolean(
        container
            ? (container.hasMore !== undefined ? container.hasMore : container.has_more)
            : false
    );

    const rawNextOffset = container
        ? (container.nextOffset !== undefined ? container.nextOffset : container.next_offset)
        : null;

    const nextOffset =
        typeof rawNextOffset === 'number' && Number.isFinite(rawNextOffset)
            ? rawNextOffset
            : requestedOffset + items.length;

    return {
        items,
        hasMore,
        nextOffset
    };
}

function inspectFields(obj, keys) {
    if (!obj || typeof obj !== 'object') {
        return { keyExists: false, value: null };
    }

    let keyExists = false;

    for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined) {
            keyExists = true;
            const raw = obj[key];
            if (raw !== null && String(raw).trim() !== '') {
                return { keyExists: true, value: raw };
            }
        }
    }

    return { keyExists, value: null };
}

function formatTextField(raw) {
    if (raw === undefined || raw === null) return null;
    if (typeof raw === 'string' || typeof raw === 'number') {
        const trimmed = String(raw).trim();
        return trimmed ? trimmed : null;
    }
    return null;
}

function formatResponsibleField(raw) {
    if (raw === undefined || raw === null) return null;
    const candidate = typeof raw === 'object'
        ? (raw.full_name ?? raw.name ?? raw.nome ?? raw.id ?? null)
        : raw;
    if (candidate === undefined || candidate === null) return null;
    const trimmed = String(candidate).trim();
    if (!trimmed) return null;
    // O UUID continua na RPC para auditoria, mas não é o nome do responsável.
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)) {
        return 'Nome indisponível';
    }
    return trimmed;
}

function parseDateOnlyBr(value) {
    if (value === undefined || value === null) return null;
    const str = String(value).trim();
    if (!str) return null;
    const match = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
        return `${match[3]}/${match[2]}/${match[1]}`;
    }
    return null;
}

function parseTimeOnlyBr(value) {
    if (value === undefined || value === null) return null;
    const str = String(value).trim();
    if (!str) return null;
    const match = str.match(
        /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(?:[+-]\d{2}(?::?\d{2})?|Z)?$/i
    );
    if (match) {
        return `${match[1]}:${match[2]}`;
    }
    return null;
}

function parseTimestampPartsBr(value) {
    if (value === undefined || value === null) return null;
    const str = String(value).trim();
    if (!str) return null;

    const dateOnly = parseDateOnlyBr(str);
    if (dateOnly) {
        return { date: dateOnly, time: null };
    }

    const parsed = new Date(str);
    if (!Number.isNaN(parsed.getTime())) {
        const day = String(parsed.getDate()).padStart(2, '0');
        const month = String(parsed.getMonth() + 1).padStart(2, '0');
        const year = parsed.getFullYear();
        const hours = String(parsed.getHours()).padStart(2, '0');
        const minutes = String(parsed.getMinutes()).padStart(2, '0');
        return {
            date: `${day}/${month}/${year}`,
            time: `${hours}:${minutes}`
        };
    }

    return { date: str, time: null };
}

function resolveDateAndTime(item, { dateKeys = [], timeKeys = [], timestampKeys = [] }) {
    const dateField = inspectFields(item, dateKeys);
    const timeField = inspectFields(item, timeKeys);
    const timestampField = inspectFields(item, timestampKeys);

    const explicitDate =
        parseDateOnlyBr(dateField.value) ||
        (dateField.value !== null ? parseTimestampPartsBr(dateField.value)?.date : null);
    const explicitTime =
        parseTimeOnlyBr(timeField.value) ||
        (timeField.value !== null ? formatTextField(timeField.value) : null);
    const timestampParts =
        timestampField.value !== null ? parseTimestampPartsBr(timestampField.value) : null;

    return {
        date: explicitDate || timestampParts?.date || null,
        time: explicitTime || timestampParts?.time || null
    };
}

function extractNumericSortKey(item, keys) {
    const { value } = inspectFields(item, keys);
    if (value === null) return null;
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
}

function extractTimestampSortKey(item, keys) {
    const { value } = inspectFields(item, keys);
    if (value === null) return null;
    const str = String(value).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
        const [y, m, d] = str.split('-').map(Number);
        return new Date(y, m - 1, d).getTime();
    }
    const ms = new Date(str).getTime();
    return Number.isNaN(ms) ? null : ms;
}

function sortRecoletasChronologically(records) {
    return records
        .map((record, originalIndex) => ({ record, originalIndex }))
        .sort((a, b) => {
            const attemptKeys = [
                'attempt_number',
                'recollection_number',
                'attempt',
                'numero_tentativa'
            ];
            const aAttempt = extractNumericSortKey(a.record, attemptKeys);
            const bAttempt = extractNumericSortKey(b.record, attemptKeys);
            if (aAttempt !== null && bAttempt !== null && aAttempt !== bAttempt) {
                return aAttempt - bAttempt;
            }

            const tsKeys = [
                'requested_at',
                'request_at',
                'created_at',
                'solicitado_em',
                'request_date',
                'requested_date'
            ];
            const aTs = extractTimestampSortKey(a.record, tsKeys);
            const bTs = extractTimestampSortKey(b.record, tsKeys);
            if (aTs !== null && bTs !== null && aTs !== bTs) {
                return aTs - bTs;
            }

            const aVer = extractNumericSortKey(a.record, ['collection_version']);
            const bVer = extractNumericSortKey(b.record, ['collection_version']);
            if (aVer !== null && bVer !== null && aVer !== bVer) {
                return aVer - bVer;
            }

            return a.originalIndex - b.originalIndex;
        })
        .map((entry) => entry.record);
}

function resolveStatusVisual(rawStatus) {
    const statusText = formatTextField(rawStatus);
    if (!statusText) {
        return {
            available: false,
            code: '',
            label: 'Indisponível',
            bgColor: '#f1f5f9',
            borderColor: '#cbd5e1',
            textColor: '#64748b',
            Icon: Info
        };
    }

    const upper = statusText.toUpperCase();
    if (upper === 'PENDENTE') {
        return {
            available: true,
            code: upper,
            label: 'Pendente',
            bgColor: '#fffbeb',
            borderColor: '#fde68a',
            textColor: '#b45309',
            Icon: Clock
        };
    }

    if (upper === 'COLETADA') {
        return {
            available: true,
            code: upper,
            label: 'Realizada (Coletada)',
            bgColor: '#ecfdf5',
            borderColor: '#a7f3d0',
            textColor: '#047857',
            Icon: CheckCircle2
        };
    }

    if (upper === 'CANCELADA' || upper === 'ENCERRADA') {
        return {
            available: true,
            code: upper,
            label: 'Encerrada (Cancelada)',
            bgColor: '#fef2f2',
            borderColor: '#fecaca',
            textColor: '#b91c1c',
            Icon: XCircle
        };
    }

    return {
        available: true,
        code: upper,
        label: statusText,
        bgColor: '#eff6ff',
        borderColor: '#bfdbfe',
        textColor: '#1d4ed8',
        Icon: Info
    };
}

function mapAttemptForDisplay(item) {
    let hasUnavailableFields = false;
    const markIfUnavailable = (val) => {
        if (val === null || val === undefined) {
            hasUnavailableFields = true;
        }
        return val;
    };

    // 1. Número da tentativa (sem inventar pelo índice)
    const attemptInspect = inspectFields(item, [
        'attempt_number',
        'recollection_number',
        'attempt',
        'numero_tentativa'
    ]);
    let attemptLabel = null;
    if (attemptInspect.value !== null) {
        const num = Number(attemptInspect.value);
        attemptLabel =
            Number.isInteger(num) && num > 0
                ? `${num}ª tentativa`
                : `Tentativa ${String(attemptInspect.value).trim()}`;
    } else {
        hasUnavailableFields = true;
    }

    // A RPC retorna collection_version ATUAL do resultado, não a versão histórica.
    // Na solicitação, o banco garante attempt_number = nova versão da coleta.
    const historicalVersion = item.attempt_number;
    const hasCollectionVersion = Number.isInteger(historicalVersion) && historicalVersion > 0;
    const collectionVersionDisplay = hasCollectionVersion ? String(historicalVersion) : null;
    if (!hasCollectionVersion) {
        hasUnavailableFields = true;
    }

    // 3. Status da recoleta
    const statusInspect = inspectFields(item, ['status', 'recollection_status']);
    const statusInfo = resolveStatusVisual(statusInspect.value);
    if (!statusInfo.available) {
        hasUnavailableFields = true;
    }

    // 4. Motivo da solicitação
    const reasonInspect = inspectFields(item, [
        'reason',
        'request_reason',
        'recollection_reason',
        'motivo'
    ]);
    const requestReason = markIfUnavailable(formatTextField(reasonInspect.value));

    // 5. Data, horário e responsável pela solicitação
    const requestDateTime = resolveDateAndTime(item, {
        dateKeys: ['request_date', 'requested_date', 'data_solicitacao'],
        timeKeys: ['request_time', 'requested_time', 'hora_solicitacao'],
        timestampKeys: ['requested_at', 'request_at', 'created_at', 'solicitado_em']
    });
    const requestDate = markIfUnavailable(requestDateTime.date);
    const requestTime = markIfUnavailable(requestDateTime.time);

    const requestResponsibleInspect = inspectFields(item, [
        'requested_by_name',
        'requester_name',
        'requested_by_full_name',
        'requested_by_user_name',
        'created_by_name',
        'solicitado_por_nome',
        'solicitante_nome',
        'requested_by_email',
        'requested_by',
        'created_by',
        'solicitado_por'
    ]);
    const requestResponsible = markIfUnavailable(
        formatResponsibleField(requestResponsibleInspect.value)
    );

    // 6. Observações
    const notesInspect = inspectFields(item, [
        'request_notes',
        'notes',
        'observacoes',
        'observation',
        'request_observation'
    ]);
    const notesText = formatTextField(notesInspect.value);
    const notesFieldPresent = notesInspect.keyExists;
    if (!notesFieldPresent && !notesText) {
        hasUnavailableFields = true;
    }

    const collectionNotesInspect = inspectFields(item, [
        'collection_notes',
        'collected_notes',
        'registration_notes',
        'register_notes',
        'observacoes_coleta'
    ]);
    const collectionNotesText = formatTextField(collectionNotesInspect.value);

    // 7. Nova coleta (quando realizada)
    const collectionDateTime = resolveDateAndTime(item, {
        dateKeys: [
            'collection_date',
            'collected_date',
            'new_collection_date',
            'data_coleta',
            'data_recoleta'
        ],
        timeKeys: [
            'collection_time',
            'collected_time',
            'new_collection_time',
            'hora_coleta',
            'hora_recoleta'
        ],
        timestampKeys: ['collected_at', 'registered_at', 'coletado_em']
    });
    const collectionResponsibleInspect = inspectFields(item, [
        'collected_by_name',
        'collector_name',
        'collected_by_full_name',
        'collected_by_user_name',
        'registered_by_name',
        'coletado_por_nome',
        'collected_by_email',
        'registered_by_email',
        'collected_by',
        'registered_by',
        'coletado_por'
    ]);
    const collectionResponsibleValue = formatResponsibleField(collectionResponsibleInspect.value);

    const showCollectionSection =
        statusInfo.code === 'COLETADA' ||
        Boolean(
            collectionDateTime.date ||
                collectionDateTime.time ||
                collectionResponsibleValue ||
                collectionNotesText
        );

    const collectionDate = showCollectionSection
        ? markIfUnavailable(collectionDateTime.date)
        : null;
    const collectionTime = showCollectionSection
        ? markIfUnavailable(collectionDateTime.time)
        : null;
    const collectionResponsible = showCollectionSection
        ? markIfUnavailable(collectionResponsibleValue)
        : null;

    // 8. Encerramento (quando encerrada)
    const closureReasonInspect = inspectFields(item, [
        'close_reason',
        'closed_reason',
        'closure_reason',
        'cancel_reason',
        'cancelled_reason',
        'canceled_reason',
        'cancellation_reason',
        'closing_reason',
        'motivo_encerramento',
        'justificativa_encerramento',
        'justificativa'
    ]);
    const closureReasonValue = formatTextField(closureReasonInspect.value);

    const closureDateTime = resolveDateAndTime(item, {
        dateKeys: [
            'closed_date',
            'closure_date',
            'cancel_date',
            'cancelled_date',
            'data_encerramento',
            'data_cancelamento'
        ],
        timeKeys: [
            'closed_time',
            'closure_time',
            'cancel_time',
            'cancelled_time',
            'hora_encerramento',
            'hora_cancelamento'
        ],
        timestampKeys: [
            'closed_at',
            'cancelled_at',
            'canceled_at',
            'encerrado_em',
            'cancelado_em'
        ]
    });

    const closureResponsibleInspect = inspectFields(item, [
        'closed_by_name',
        'cancelled_by_name',
        'canceled_by_name',
        'closer_name',
        'closed_by_full_name',
        'cancelled_by_full_name',
        'closed_by_user_name',
        'cancelled_by_user_name',
        'encerrado_por_nome',
        'cancelado_por_nome',
        'closed_by_email',
        'cancelled_by_email',
        'closed_by',
        'cancelled_by',
        'canceled_by',
        'encerrado_por',
        'cancelado_por'
    ]);
    const closureResponsibleValue = formatResponsibleField(closureResponsibleInspect.value);

    const showClosureSection =
        statusInfo.code === 'CANCELADA' ||
        statusInfo.code === 'ENCERRADA' ||
        Boolean(
            closureReasonValue ||
                closureDateTime.date ||
                closureDateTime.time ||
                closureResponsibleValue
        );

    const closureReason = showClosureSection
        ? markIfUnavailable(closureReasonValue)
        : null;
    const closureDate = showClosureSection
        ? markIfUnavailable(closureDateTime.date)
        : null;
    const closureTime = showClosureSection ? closureDateTime.time : null;
    const closureResponsible = showClosureSection
        ? markIfUnavailable(closureResponsibleValue)
        : null;

    return {
        key: item.recollection_id || item.id || null,
        attemptLabel,
        collectionVersionDisplay,
        statusInfo,
        requestReason,
        requestDate,
        requestTime,
        requestResponsible,
        notesText,
        notesFieldPresent,
        collectionNotesText,
        showCollectionSection,
        collectionDate,
        collectionTime,
        collectionResponsible,
        showClosureSection,
        closureReason,
        closureDate,
        closureTime,
        closureResponsible,
        hasUnavailableFields
    };
}

function resolveHeaderSummary(records, examContext) {
    const firstRecord = Array.isArray(records) && records.length > 0 ? records[0] : null;

    const rpcPatientName = formatTextField(
        inspectFields(firstRecord, [
            'patient_name',
            'patient_full_name',
            'full_name',
            'paciente_nome',
            'pacienteNome'
        ]).value
    );
    const rpcPatientCode = formatTextField(
        inspectFields(firstRecord, ['patient_code', 'paciente_codigo', 'pacienteCode']).value
    );
    const rpcProtocol = formatTextField(
        inspectFields(firstRecord, [
            'protocol_number',
            'protocolo',
            'attendance_protocol'
        ]).value
    );
    const rpcExamCode = formatTextField(
        inspectFields(firstRecord, ['exam_code', 'exame_codigo', 'exameCodigo']).value
    );
    const rpcExamName = formatTextField(
        inspectFields(firstRecord, ['exam_name', 'exame_nome', 'exameNome']).value
    );

    const patientName = rpcPatientName || formatTextField(examContext?.patientName);
    const patientCode = rpcPatientCode || formatTextField(examContext?.patientCode);
    const rawProtocol = rpcProtocol || formatTextField(examContext?.protocolNumber);
    const examCode = rpcExamCode || formatTextField(examContext?.examCode);
    const examName = rpcExamName || formatTextField(examContext?.examName);

    return {
        patientName,
        patientCode,
        protocolDisplay: rawProtocol ? formatProtocolDisplay(rawProtocol) : null,
        examDisplay: [examCode, examName].filter(Boolean).join(' — ') || null
    };
}

const UnavailableBadge = ({ text = 'Indisponível' }) => (
    <span
        style={{
            color: '#94a3b8',
            fontStyle: 'italic',
            fontWeight: 400
        }}
    >
        {text}
    </span>
);

const FieldItem = ({ label, value, unavailableText = 'Indisponível', fullWidth = false }) => (
    <div style={{ gridColumn: fullWidth ? '1 / -1' : 'auto', minWidth: 0 }}>
        <span
            style={{
                display: 'block',
                fontSize: '0.73rem',
                fontWeight: 600,
                color: '#64748b',
                textTransform: 'uppercase',
                letterSpacing: '0.02em',
                marginBottom: '2px'
            }}
        >
            {label}
        </span>
        <div
            style={{
                fontSize: '0.84rem',
                color: '#0f172a',
                fontWeight: 500,
                lineHeight: 1.4,
                wordBreak: 'break-word'
            }}
        >
            {value !== null && value !== undefined && String(value).trim() !== '' ? (
                value
            ) : (
                <UnavailableBadge text={unavailableText} />
            )}
        </div>
    </div>
);

const ModalHistoricoRecoletas = ({
    isOpen,
    onClose,
    tenantId,
    attendanceExamId,
    examContext = null
}) => {
    const featureEnabled = isRecoletaHistoryEnabled();

    const [records, setRecords] = useState([]);
    const [loading, setLoading] = useState(false);
    const [errorMsg, setErrorMsg] = useState(null);

    const requestIdRef = useRef(0);

    const carregarHistorico = useCallback(async () => {
        if (!featureEnabled || !isOpen) return;

        if (!tenantId) {
            setRecords([]);
            setLoading(false);
            setErrorMsg('Não foi possível identificar o tenant ativo para consultar o histórico.');
            return;
        }

        if (!attendanceExamId) {
            setRecords([]);
            setLoading(false);
            setErrorMsg(
                'O identificador do exame no atendimento (attendance_exam_id) está indisponível neste registro.'
            );
            return;
        }

        const reqId = ++requestIdRef.current;
        setLoading(true);
        setErrorMsg(null);

        try {
            const accumulated = [];
            const seenIds = new Set();
            let offset = 0;
            let pageCount = 0;
            let keepFetching = true;

            while (keepFetching && pageCount < MAX_HISTORY_PAGES) {
                pageCount += 1;

                const rawResponse = await laboratorioRecoletasService.listarRecoletas({
                    p_tenant_id: tenantId,
                    p_status: 'TODAS',
                    p_patient_id: null,
                    p_attendance_exam_id: attendanceExamId,
                    p_offset: offset,
                    p_limit: HISTORY_PAGE_SIZE
                });

                if (reqId !== requestIdRef.current) {
                    return;
                }

                const parsed = parseHistoryPageResponse(rawResponse, offset);

                for (const item of parsed.items) {
                    const uniqueId =
                        item.recollection_id !== undefined && item.recollection_id !== null
                            ? String(item.recollection_id)
                            : item.id !== undefined && item.id !== null
                                ? String(item.id)
                                : null;

                    if (uniqueId) {
                        if (seenIds.has(uniqueId)) continue;
                        seenIds.add(uniqueId);
                    }
                    accumulated.push(item);
                }

                if (!parsed.hasMore || parsed.items.length === 0) {
                    keepFetching = false;
                } else {
                    const nextOffsetCandidate =
                        typeof parsed.nextOffset === 'number' &&
                        Number.isFinite(parsed.nextOffset) &&
                        parsed.nextOffset > offset
                            ? parsed.nextOffset
                            : offset + parsed.items.length;

                    if (nextOffsetCandidate <= offset) {
                        keepFetching = false;
                    } else {
                        offset = nextOffsetCandidate;
                    }
                }
            }

            if (reqId !== requestIdRef.current) {
                return;
            }

            if (keepFetching) {
                throw new Error('Não foi possível carregar todo o histórico de recoletas.');
            }
            setRecords(sortRecoletasChronologically(accumulated));
        } catch (err) {
            if (reqId !== requestIdRef.current) {
                return;
            }
            console.error('[ModalHistoricoRecoletas] Erro ao carregar histórico de recoletas:', err);
            const code = String(err?.code || '').toUpperCase();
            if (code === '42501') {
                setErrorMsg(
                    'Consulta de histórico indisponível para o perfil atual ou serviço de recoleta ainda desabilitado no banco.'
                );
            } else {
                setErrorMsg(
                    err?.message || 'Não foi possível carregar o histórico de recoletas. Tente novamente.'
                );
            }
            setRecords([]);
        } finally {
            if (reqId === requestIdRef.current) {
                setLoading(false);
            }
        }
    }, [featureEnabled, isOpen, tenantId, attendanceExamId]);

    useEffect(() => {
        if (!featureEnabled || !isOpen) {
            requestIdRef.current += 1;
            setRecords([]);
            setErrorMsg(null);
            setLoading(false);
            return;
        }

        carregarHistorico();

        return () => {
            requestIdRef.current += 1;
        };
    }, [featureEnabled, isOpen, carregarHistorico]);

    useEffect(() => {
        if (!featureEnabled || !isOpen) return;
        const handleKeyDown = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onClose?.();
            }
        };
        window.addEventListener('keydown', handleKeyDown, true);
        return () => window.removeEventListener('keydown', handleKeyDown, true);
    }, [featureEnabled, isOpen, onClose]);

    if (!featureEnabled || !isOpen) {
        return null;
    }

    const headerSummary = resolveHeaderSummary(records, examContext);
    const mappedAttempts = records.map(mapAttemptForDisplay);
    const anyUnavailableField = mappedAttempts.some((item) => item.hasUnavailableFields);

    const modalNode = (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-historico-recoletas-title"
            onClick={(e) => {
                if (e.target === e.currentTarget) {
                    onClose?.();
                }
            }}
            style={{
                position: 'fixed',
                inset: 0,
                backgroundColor: 'rgba(15, 23, 42, 0.55)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 10050,
                padding: '1rem'
            }}
        >
            <div
                style={{
                    backgroundColor: '#ffffff',
                    borderRadius: '12px',
                    maxWidth: '680px',
                    width: '100%',
                    maxHeight: '90vh',
                    boxShadow:
                        '0 20px 25px -5px rgba(15, 23, 42, 0.18), 0 8px 10px -6px rgba(15, 23, 42, 0.1)',
                    border: '1px solid #e2e8f0',
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden'
                }}
            >
                {/* Cabeçalho */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: '0.75rem',
                        padding: '1.15rem 1.35rem 0.95rem',
                        borderBottom: '1px solid #e2e8f0',
                        flexShrink: 0
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <div
                            style={{
                                width: '40px',
                                height: '40px',
                                borderRadius: '10px',
                                backgroundColor: '#eff6ff',
                                color: '#2563eb',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0
                            }}
                        >
                            <History size={20} />
                        </div>
                        <div>
                            <h2
                                id="modal-historico-recoletas-title"
                                style={{
                                    margin: 0,
                                    fontSize: '1.05rem',
                                    fontWeight: 700,
                                    color: '#0f172a'
                                }}
                            >
                                Histórico de recoletas do exame
                            </h2>
                            <p
                                style={{
                                    margin: '0.15rem 0 0 0',
                                    fontSize: '0.81rem',
                                    color: '#64748b'
                                }}
                            >
                                Consulta somente leitura em ordem cronológica
                            </p>
                        </div>
                    </div>

                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                        {Boolean(tenantId && attendanceExamId) && (
                            <button
                                type="button"
                                onClick={carregarHistorico}
                                disabled={loading}
                                title="Atualizar histórico"
                                style={{
                                    height: '32px',
                                    padding: '0 0.65rem',
                                    borderRadius: '6px',
                                    border: '1px solid #cbd5e1',
                                    backgroundColor: '#ffffff',
                                    color: '#334155',
                                    fontSize: '0.78rem',
                                    fontWeight: 600,
                                    cursor: loading ? 'not-allowed' : 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '0.35rem'
                                }}
                            >
                                <RefreshCw size={13} className={loading ? 'spin animate-spin' : ''} />
                                Atualizar
                            </button>
                        )}

                        <button
                            type="button"
                            onClick={() => onClose?.()}
                            title="Fechar"
                            style={{
                                border: 'none',
                                background: 'transparent',
                                color: '#64748b',
                                cursor: 'pointer',
                                padding: '4px',
                                borderRadius: '6px',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center'
                            }}
                        >
                            <X size={18} />
                        </button>
                    </div>
                </div>

                {/* Corpo com rolagem */}
                <div
                    style={{
                        padding: '1rem 1.35rem',
                        overflowY: 'auto',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.95rem',
                        flex: 1
                    }}
                >
                    {/* Identificação do exame / paciente */}
                    <div
                        style={{
                            backgroundColor: '#f8fafc',
                            border: '1px solid #e2e8f0',
                            borderRadius: '8px',
                            padding: '0.75rem 0.9rem',
                            display: 'grid',
                            gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                            gap: '0.55rem 0.9rem',
                            fontSize: '0.83rem'
                        }}
                    >
                        <div style={{ minWidth: 0 }}>
                            <span
                                style={{
                                    color: '#64748b',
                                    fontSize: '0.73rem',
                                    fontWeight: 600,
                                    display: 'block',
                                    textTransform: 'uppercase'
                                }}
                            >
                                Paciente
                            </span>
                            <strong
                                style={{
                                    color: '#0f172a',
                                    display: 'block',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap'
                                }}
                            >
                                {headerSummary.patientName ? (
                                    <>
                                        {headerSummary.patientName}
                                        {headerSummary.patientCode
                                            ? ` (Cód. ${headerSummary.patientCode})`
                                            : ''}
                                    </>
                                ) : (
                                    <UnavailableBadge />
                                )}
                            </strong>
                        </div>

                        <div style={{ minWidth: 0 }}>
                            <span
                                style={{
                                    color: '#64748b',
                                    fontSize: '0.73rem',
                                    fontWeight: 600,
                                    display: 'block',
                                    textTransform: 'uppercase'
                                }}
                            >
                                Protocolo
                            </span>
                            <strong style={{ color: '#1d4ed8', display: 'block' }}>
                                {headerSummary.protocolDisplay || <UnavailableBadge />}
                            </strong>
                        </div>

                        <div style={{ gridColumn: '1 / -1', minWidth: 0 }}>
                            <span
                                style={{
                                    color: '#64748b',
                                    fontSize: '0.73rem',
                                    fontWeight: 600,
                                    display: 'block',
                                    textTransform: 'uppercase'
                                }}
                            >
                                Exame
                            </span>
                            <strong style={{ color: '#0f172a', display: 'block' }}>
                                {headerSummary.examDisplay || <UnavailableBadge />}
                            </strong>
                        </div>
                    </div>

                    {/* Estados de carregamento, erro, vazio ou lista cronológica */}
                    {loading ? (
                        <div
                            style={{
                                padding: '2.5rem 1rem',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '0.6rem',
                                color: '#64748b'
                            }}
                        >
                            <Loader2 size={24} className="spin animate-spin text-primary" />
                            <span style={{ fontSize: '0.88rem', fontWeight: 500 }}>
                                Carregando histórico completo de tentativas...
                            </span>
                        </div>
                    ) : errorMsg ? (
                        <div
                            role="alert"
                            style={{
                                backgroundColor: '#fef2f2',
                                border: '1px solid #fecaca',
                                borderRadius: '8px',
                                padding: '0.8rem 0.95rem',
                                color: '#b91c1c',
                                fontSize: '0.84rem',
                                fontWeight: 500,
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: '0.55rem',
                                lineHeight: 1.45
                            }}
                        >
                            <AlertCircle size={17} style={{ flexShrink: 0, marginTop: '1px' }} />
                            <span>{errorMsg}</span>
                        </div>
                    ) : mappedAttempts.length === 0 ? (
                        <div
                            style={{
                                padding: '2.25rem 1rem',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '0.45rem',
                                textAlign: 'center',
                                border: '1px dashed #cbd5e1',
                                borderRadius: '8px',
                                backgroundColor: '#f8fafc'
                            }}
                        >
                            <Inbox size={28} style={{ color: '#94a3b8' }} />
                            <strong style={{ fontSize: '0.92rem', color: '#0f172a' }}>
                                Nenhuma tentativa de recoleta encontrada
                            </strong>
                            <p
                                style={{
                                    margin: 0,
                                    fontSize: '0.82rem',
                                    color: '#64748b',
                                    maxWidth: '420px'
                                }}
                            >
                                Não há registros de recoleta retornados para este exame no atendimento.
                            </p>
                        </div>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                            {mappedAttempts.map((attempt, index) => {
                                const StatusIcon = attempt.statusInfo.Icon;
                                const cardKey = attempt.key || `attempt-item-${index}`;

                                const observationsValue = attempt.notesText
                                    ? attempt.notesText
                                    : attempt.notesFieldPresent
                                        ? 'Nenhuma observação informada'
                                        : null;

                                const closureDateDisplay = attempt.closureDate
                                    ? attempt.closureTime
                                        ? `${attempt.closureDate} às ${attempt.closureTime}`
                                        : attempt.closureDate
                                    : null;

                                return (
                                    <div
                                        key={cardKey}
                                        style={{
                                            border: '1px solid #e2e8f0',
                                            borderRadius: '10px',
                                            backgroundColor: '#ffffff',
                                            overflow: 'hidden'
                                        }}
                                    >
                                        {/* Topo do cartão da tentativa */}
                                        <div
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'space-between',
                                                flexWrap: 'wrap',
                                                gap: '0.5rem',
                                                padding: '0.65rem 0.9rem',
                                                backgroundColor: '#f8fafc',
                                                borderBottom: '1px solid #e2e8f0'
                                            }}
                                        >
                                            <div
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '0.55rem',
                                                    flexWrap: 'wrap'
                                                }}
                                            >
                                                <strong
                                                    style={{
                                                        fontSize: '0.88rem',
                                                        color: '#0f172a'
                                                    }}
                                                >
                                                    {attempt.attemptLabel || (
                                                        <>
                                                            Tentativa:{' '}
                                                            <UnavailableBadge />
                                                        </>
                                                    )}
                                                </strong>

                                                <span
                                                    style={{
                                                        fontSize: '0.76rem',
                                                        fontWeight: 600,
                                                        color: '#475569',
                                                        backgroundColor: '#e2e8f0',
                                                        borderRadius: '6px',
                                                        padding: '2px 7px'
                                                    }}
                                                >
                                                    Versão solicitada:{' '}
                                                    {attempt.collectionVersionDisplay !== null ? (
                                                        attempt.collectionVersionDisplay
                                                    ) : (
                                                        <UnavailableBadge />
                                                    )}
                                                </span>
                                            </div>

                                            <span
                                                style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '0.35rem',
                                                    padding: '3px 9px',
                                                    borderRadius: '999px',
                                                    fontSize: '0.76rem',
                                                    fontWeight: 700,
                                                    backgroundColor: attempt.statusInfo.bgColor,
                                                    border: `1px solid ${attempt.statusInfo.borderColor}`,
                                                    color: attempt.statusInfo.textColor
                                                }}
                                            >
                                                <StatusIcon size={13} />
                                                Status: {attempt.statusInfo.label}
                                            </span>
                                        </div>

                                        {/* Dados da Solicitação */}
                                        <div
                                            style={{
                                                padding: '0.8rem 0.9rem',
                                                display: 'flex',
                                                flexDirection: 'column',
                                                gap: '0.75rem'
                                            }}
                                        >
                                            <div
                                                style={{
                                                    display: 'grid',
                                                    gridTemplateColumns:
                                                        'repeat(3, minmax(0, 1fr))',
                                                    gap: '0.6rem 0.85rem'
                                                }}
                                            >
                                                <FieldItem
                                                    label="Motivo da solicitação"
                                                    value={attempt.requestReason}
                                                    fullWidth
                                                />

                                                <FieldItem
                                                    label="Data da solicitação"
                                                    value={attempt.requestDate}
                                                />

                                                <FieldItem
                                                    label="Horário da solicitação"
                                                    value={attempt.requestTime}
                                                />

                                                <FieldItem
                                                    label="Responsável pela solicitação"
                                                    value={attempt.requestResponsible}
                                                />

                                                <FieldItem
                                                    label="Observações"
                                                    value={observationsValue}
                                                    fullWidth
                                                />
                                            </div>

                                            {/* Bloco: Nova Coleta (somente quando realizada) */}
                                            {attempt.showCollectionSection && (
                                                <div
                                                    style={{
                                                        backgroundColor: '#f0fdf4',
                                                        border: '1px solid #bbf7d0',
                                                        borderRadius: '8px',
                                                        padding: '0.7rem 0.8rem',
                                                        display: 'flex',
                                                        flexDirection: 'column',
                                                        gap: '0.55rem'
                                                    }}
                                                >
                                                    <div
                                                        style={{
                                                            fontSize: '0.78rem',
                                                            fontWeight: 700,
                                                            color: '#166534',
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            gap: '0.4rem'
                                                        }}
                                                    >
                                                        <CheckCircle2 size={14} />
                                                        Dados da nova coleta realizada
                                                    </div>

                                                    <div
                                                        style={{
                                                            display: 'grid',
                                                            gridTemplateColumns:
                                                                'repeat(3, minmax(0, 1fr))',
                                                            gap: '0.55rem 0.85rem'
                                                        }}
                                                    >
                                                        <FieldItem
                                                            label="Data da nova coleta"
                                                            value={attempt.collectionDate}
                                                        />

                                                        <FieldItem
                                                            label="Horário da nova coleta"
                                                            value={attempt.collectionTime}
                                                        />

                                                        <FieldItem
                                                            label="Responsável pela nova coleta"
                                                            value={attempt.collectionResponsible}
                                                        />

                                                        {attempt.collectionNotesText && (
                                                            <FieldItem
                                                                label="Observações da nova coleta"
                                                                value={attempt.collectionNotesText}
                                                                fullWidth
                                                            />
                                                        )}
                                                    </div>
                                                </div>
                                            )}

                                            {/* Bloco: Encerramento (somente quando encerrada) */}
                                            {attempt.showClosureSection && (
                                                <div
                                                    style={{
                                                        backgroundColor: '#fef2f2',
                                                        border: '1px solid #fecaca',
                                                        borderRadius: '8px',
                                                        padding: '0.7rem 0.8rem',
                                                        display: 'flex',
                                                        flexDirection: 'column',
                                                        gap: '0.55rem'
                                                    }}
                                                >
                                                    <div
                                                        style={{
                                                            fontSize: '0.78rem',
                                                            fontWeight: 700,
                                                            color: '#991b1b',
                                                            display: 'flex',
                                                            alignItems: 'center',
                                                            gap: '0.4rem'
                                                        }}
                                                    >
                                                        <XCircle size={14} />
                                                        Dados do encerramento da recoleta
                                                    </div>

                                                    <div
                                                        style={{
                                                            display: 'grid',
                                                            gridTemplateColumns:
                                                                'repeat(2, minmax(0, 1fr))',
                                                            gap: '0.55rem 0.85rem'
                                                        }}
                                                    >
                                                        <FieldItem
                                                            label="Justificativa do encerramento"
                                                            value={attempt.closureReason}
                                                            fullWidth
                                                        />

                                                        <FieldItem
                                                            label="Data do encerramento"
                                                            value={closureDateDisplay}
                                                        />

                                                        <FieldItem
                                                            label="Responsável pelo encerramento"
                                                            value={attempt.closureResponsible}
                                                        />
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}

                            {anyUnavailableField && (
                                <div
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '0.45rem',
                                        fontSize: '0.77rem',
                                        color: '#64748b',
                                        padding: '0.4rem 0.2rem 0'
                                    }}
                                >
                                    <Info size={14} style={{ flexShrink: 0, color: '#94a3b8' }} />
                                    <span>
                                        Campos exibidos como <em>Indisponível</em> não foram
                                        retornados pela consulta deste registro.
                                    </span>
                                </div>
                            )}
                        </div>
                    )}
                </div>

                {/* Rodapé somente leitura */}
                <div
                    style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: '0.75rem',
                        padding: '0.85rem 1.35rem',
                        borderTop: '1px solid #e2e8f0',
                        backgroundColor: '#f8fafc',
                        flexShrink: 0
                    }}
                >
                    <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: 500 }}>
                        {!loading && !errorMsg
                            ? `${mappedAttempts.length} ${
                                  mappedAttempts.length === 1
                                      ? 'tentativa carregada'
                                      : 'tentativas carregadas'
                              }`
                            : ''}
                    </span>

                    <button
                        type="button"
                        onClick={() => onClose?.()}
                        style={{
                            height: '36px',
                            padding: '0 1.1rem',
                            borderRadius: '8px',
                            border: '1px solid #cbd5e1',
                            backgroundColor: '#ffffff',
                            color: '#0f172a',
                            fontSize: '0.85rem',
                            fontWeight: 600,
                            cursor: 'pointer'
                        }}
                    >
                        Fechar
                    </button>
                </div>
            </div>
        </div>
    );

    if (typeof document !== 'undefined') {
        return createPortal(modalNode, document.body);
    }

    return modalNode;
};

export default ModalHistoricoRecoletas;
