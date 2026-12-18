import React, { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
    RotateCcw,
    RefreshCw,
    Loader2,
    AlertCircle,
    AlertTriangle,
    CheckCircle2,
    History,
    XCircle,
    ChevronLeft,
    ChevronRight,
    Info,
    Inbox,
    X
} from 'lucide-react';
import { laboratorioRecoletasService } from '../../services/api/laboratorioRecoletas.service';
import { formatProtocolDisplay, formatAttendanceOrigin } from '../../utils/laboratorioHelpers';
import ModalHistoricoRecoletas from './ModalHistoricoRecoletas';

export const isRecoletaManagementEnabled = () =>
    import.meta.env.VITE_LAB_RECOLETA_ENABLED === 'true';

const PAGE_SIZE = 50;

export const RECOLETA_TABS = Object.freeze([
    {
        key: 'PENDENTE',
        label: 'Pendentes',
        rpcStatus: 'PENDENTE',
        emptyTitle: 'Nenhuma recoleta pendente',
        emptyDescription: 'Não há solicitações de recoleta aguardando nova coleta no momento.'
    },
    {
        key: 'COLETADA',
        label: 'Realizadas',
        rpcStatus: 'COLETADA',
        emptyTitle: 'Nenhuma recoleta realizada',
        emptyDescription: 'Não foram encontradas recoletas registradas como coletadas.'
    },
    {
        key: 'CANCELADA',
        label: 'Encerradas',
        rpcStatus: 'CANCELADA',
        emptyTitle: 'Nenhuma recoleta encerrada',
        emptyDescription: 'Não foram encontradas solicitações de recoleta encerradas ou canceladas.'
    }
]);

export const ROLES_CAN_REGISTER_RECOLETA = new Set([
    'SUPERADMIN',
    'ADMIN',
    'GESTOR',
    'ADMINISTRADOR',
    'OPERADOR',
    'RECEPCAO',
    'COLETA',
    'TECNICO'
]);

export const ROLES_CAN_CLOSE_RECOLETA = new Set([
    'SUPERADMIN',
    'ADMIN',
    'GESTOR',
    'ADMINISTRADOR',
    'BIOMEDICO',
    'RECEPCAO',
    'TECNICO'
]);

function normalizeRecoletaRecord(rawItem) {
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

function parseListRecoletasResponse(rawResponse, requestedOffset) {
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

    const items = rawItems.map(normalizeRecoletaRecord).filter(Boolean);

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

function formatDateTimeBr(value) {
    if (!value) return '---';
    const str = String(value).trim();
    if (!str) return '---';

    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
        const [year, month, day] = str.split('-');
        return `${day}/${month}/${year}`;
    }

    const parsed = new Date(str);
    if (!Number.isNaN(parsed.getTime())) {
        const day = String(parsed.getDate()).padStart(2, '0');
        const month = String(parsed.getMonth() + 1).padStart(2, '0');
        const year = parsed.getFullYear();
        const hours = String(parsed.getHours()).padStart(2, '0');
        const minutes = String(parsed.getMinutes()).padStart(2, '0');
        return `${day}/${month}/${year} ${hours}:${minutes}`;
    }

    return str;
}

function formatOriginStageLabel(stage) {
    if (!stage) return '';
    const upper = String(stage).trim().toUpperCase();
    if (upper === 'RESULTADOS') return 'Resultados';
    if (upper === 'CONFERENCIA') return 'Conferência';
    if (upper === 'ATENDIMENTO' || upper === 'COLETA') return 'Atendimento / Coleta';
    return String(stage).trim();
}

function resolveOriginDisplay(item) {
    const rawAttendanceOrigin =
        item.attendance_origin ?? item.attendanceOrigin ?? item.origem_atendimento ?? '';
    const rawOriginStage =
        item.origin_stage ?? item.originStage ?? item.etapa_origem ?? item.origin ?? '';

    const formattedAttendanceOrigin = rawAttendanceOrigin
        ? (formatAttendanceOrigin(rawAttendanceOrigin) || String(rawAttendanceOrigin))
        : '';
    const formattedStage = rawOriginStage ? formatOriginStageLabel(rawOriginStage) : '';

    if (formattedAttendanceOrigin && formattedStage && formattedAttendanceOrigin !== formattedStage) {
        return {
            primary: formattedAttendanceOrigin,
            secondary: `Etapa: ${formattedStage}`
        };
    }

    return {
        primary: formattedAttendanceOrigin || formattedStage || '---',
        secondary: null
    };
}

function resolveAttemptDisplay(item) {
    const rawAttempt =
        item.attempt_number !== undefined && item.attempt_number !== null
            ? item.attempt_number
            : item.recollection_number !== undefined && item.recollection_number !== null
                ? item.recollection_number
                : item.attempt !== undefined && item.attempt !== null
                    ? item.attempt
                    : item.numero_tentativa !== undefined && item.numero_tentativa !== null
                        ? item.numero_tentativa
                        : null;

    if (rawAttempt === null || rawAttempt === '') return '---';
    const num = Number(rawAttempt);
    if (Number.isInteger(num) && num > 0) {
        return `${num}ª`;
    }
    return String(rawAttempt);
}

function getLocalDateInputValue(now = new Date()) {
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function getLocalTimeInputValue(now = new Date()) {
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
}

function isValidDateInput(dateStr) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return false;
    const [year, month, day] = dateStr.split('-').map(Number);
    const dt = new Date(year, month - 1, day);
    return (
        dt.getFullYear() === year &&
        dt.getMonth() === month - 1 &&
        dt.getDate() === day
    );
}

function isValidTimeInput(timeStr) {
    return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(timeStr);
}

function isVersionConflictError(err) {
    if (!err) return false;
    const code = String(err.code || '').toUpperCase();
    if (code === '40001') return true;

    const combined = [err.message, err.details, err.hint]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

    return (
        combined.includes('collection_version') ||
        combined.includes('versão') ||
        combined.includes('versao') ||
        combined.includes('version') ||
        combined.includes('diverg') ||
        combined.includes('concorr') ||
        combined.includes('conflit') ||
        combined.includes('conflict') ||
        combined.includes('desatualiz')
    );
}

function resolveActionErrorMessage(err, defaultMessage) {
    if (!err) return defaultMessage;

    if (isVersionConflictError(err)) {
        return 'Este registro foi alterado por outra operação (divergência na versão da coleta). Nenhuma nova tentativa automática foi executada. Feche esta janela e atualize a listagem antes de tentar novamente.';
    }

    const code = String(err.code || '').toUpperCase();
    const msgLower = String(err.message || '').toLowerCase();

    if (code === '42501' || msgLower.includes('permiss') || msgLower.includes('permission')) {
        return 'Operação não autorizada para o perfil atual ou serviço de recoleta ainda desabilitado no banco.';
    }

    if (typeof err.message === 'string' && err.message.trim()) {
        return err.message.trim();
    }

    return defaultMessage;
}

export function buildRecoletaModalSnapshot(item, fallbackStatus = '') {
    if (!item || typeof item !== 'object') return null;

    const recollectionId =
        item.recollection_id !== undefined && item.recollection_id !== null
            ? item.recollection_id
            : (item.id ?? null);

    const hasCollectionVersion =
        Object.prototype.hasOwnProperty.call(item, 'collection_version') &&
        item.collection_version !== undefined &&
        item.collection_version !== null;

    const rawProtocol =
        item.protocol_number ??
        item.protocolo ??
        item.attendance_protocol ??
        '';

    return {
        recollectionId,
        hasCollectionVersion,
        expectedCollectionVersion: hasCollectionVersion ? item.collection_version : undefined,
        status: String(item.status || fallbackStatus || '').trim().toUpperCase(),
        patientName:
            item.patient_name ??
            item.patient_full_name ??
            item.full_name ??
            item.paciente_nome ??
            item.pacienteNome ??
            '---',
        patientCode:
            item.patient_code ??
            item.paciente_codigo ??
            item.pacienteCode ??
            null,
        protocolDisplay: rawProtocol ? formatProtocolDisplay(rawProtocol) : '---',
        examCode: item.exam_code ?? item.exame_codigo ?? item.exameCodigo ?? '',
        examName: item.exam_name ?? item.exame_nome ?? item.exameNome ?? '',
        originInfo: resolveOriginDisplay(item),
        reasonText:
            item.reason ??
            item.request_reason ??
            item.recollection_reason ??
            item.motivo ??
            '---',
        notesText: item.notes ?? item.request_notes ?? null,
        requestedAtDisplay: formatDateTimeBr(
            item.requested_at ??
                item.request_date ??
                item.created_at ??
                item.solicitado_em
        ),
        attemptDisplay: resolveAttemptDisplay(item)
    };
}

function buildHistoricoTarget(item) {
    if (!item || typeof item !== 'object') return null;

    const attendanceExamId =
        item.attendance_exam_id ??
        item.attendanceExamId ??
        null;

    return {
        attendanceExamId,
        examContext: {
            patientName:
                item.patient_name ??
                item.patient_full_name ??
                item.full_name ??
                item.paciente_nome ??
                item.pacienteNome ??
                null,
            patientCode:
                item.patient_code ??
                item.paciente_codigo ??
                item.pacienteCode ??
                null,
            protocolNumber:
                item.protocol_number ??
                item.protocolo ??
                item.attendance_protocol ??
                null,
            examCode: item.exam_code ?? item.exame_codigo ?? item.exameCodigo ?? null,
            examName: item.exam_name ?? item.exame_nome ?? item.exameNome ?? null
        }
    };
}

export const RegistrarRecoletaModal = ({
    isOpen,
    target,
    canRegister,
    onClose,
    onSuccess
}) => {
    const featureEnabled = isRecoletaManagementEnabled();

    const [collectionDate, setCollectionDate] = useState('');
    const [collectionTime, setCollectionTime] = useState('');
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [errorMsg, setErrorMsg] = useState(null);
    const [versionConflictLocked, setVersionConflictLocked] = useState(false);

    const submittingLockRef = useRef(false);
    const dateInputRef = useRef(null);

    useEffect(() => {
        if (!isOpen || !featureEnabled) return;
        const now = new Date();
        setCollectionDate(getLocalDateInputValue(now));
        setCollectionTime(getLocalTimeInputValue(now));
        setNotes('');
        setSubmitting(false);
        setErrorMsg(null);
        setVersionConflictLocked(false);
        submittingLockRef.current = false;

        const timer = setTimeout(() => {
            if (dateInputRef.current) dateInputRef.current.focus();
        }, 30);

        return () => clearTimeout(timer);
    }, [isOpen, featureEnabled, target?.recollectionId]);

    useEffect(() => {
        if (!isOpen || !featureEnabled) return;
        const handleKeyDown = (e) => {
            if (e.key === 'Escape' && !submittingLockRef.current) {
                e.preventDefault();
                e.stopPropagation();
                onClose?.();
            }
        };
        window.addEventListener('keydown', handleKeyDown, true);
        return () => window.removeEventListener('keydown', handleKeyDown, true);
    }, [isOpen, featureEnabled, onClose]);

    if (!featureEnabled || !isOpen || !target) {
        return null;
    }

    const hasValidExpectedVersion =
        target.hasCollectionVersion === true &&
        typeof target.expectedCollectionVersion === 'number' &&
        Number.isInteger(target.expectedCollectionVersion) &&
        target.expectedCollectionVersion >= 0;

    const isPendingRecord = String(target.status || '').trim().toUpperCase() === 'PENDENTE';
    const trimmedDate = collectionDate.trim();
    const trimmedTime = collectionTime.trim();
    const trimmedNotes = notes.trim();

    const handleClose = () => {
        if (submittingLockRef.current || submitting) return;
        onClose?.();
    };

    const handleSubmit = async (e) => {
        if (e) e.preventDefault();
        if (submittingLockRef.current || submitting || versionConflictLocked) return;

        setErrorMsg(null);

        if (!canRegister) {
            setErrorMsg('Seu perfil não possui permissão para registrar recoleta.');
            return;
        }

        if (!isPendingRecord) {
            setErrorMsg('Somente recoletas com status PENDENTE podem ter coleta registrada.');
            return;
        }

        if (!target.recollectionId) {
            setErrorMsg('Não foi possível identificar o registro da recoleta. Atualize a listagem e tente novamente.');
            return;
        }

        if (!hasValidExpectedVersion) {
            setErrorMsg('A versão da coleta não está disponível neste registro. Atualize a listagem antes de confirmar.');
            return;
        }

        if (!trimmedDate || !isValidDateInput(trimmedDate)) {
            setErrorMsg('Informe uma data de coleta válida.');
            return;
        }

        if (!trimmedTime || !isValidTimeInput(trimmedTime)) {
            setErrorMsg('Informe uma hora de coleta válida.');
            return;
        }

        if (trimmedNotes.length > 500) {
            setErrorMsg('As observações não podem exceder 500 caracteres.');
            return;
        }

        submittingLockRef.current = true;
        setSubmitting(true);

        try {
            await laboratorioRecoletasService.registrarRecoleta({
                p_recollection_id: target.recollectionId,
                p_expected_collection_version: target.expectedCollectionVersion,
                p_collection_date: trimmedDate,
                p_collection_time: trimmedTime,
                p_notes: trimmedNotes ? trimmedNotes : null
            });

            await onSuccess?.('Nova coleta registrada com sucesso. O exame retornou ao status PENDENTE.');
        } catch (err) {
            if (isVersionConflictError(err)) {
                setVersionConflictLocked(true);
            }
            setErrorMsg(
                resolveActionErrorMessage(
                    err,
                    'Não foi possível registrar a coleta. Tente novamente.'
                )
            );
        } finally {
            submittingLockRef.current = false;
            setSubmitting(false);
        }
    };

    const examDisplay =
        [target.examCode, target.examName].filter(Boolean).join(' — ') || '---';

    const isConfirmDisabled =
        submitting ||
        versionConflictLocked ||
        !trimmedDate ||
        !trimmedTime;

    const modalNode = (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-registrar-recoleta-title"
            onClick={(e) => {
                if (e.target === e.currentTarget && !submittingLockRef.current) {
                    handleClose();
                }
            }}
            style={{
                position: 'fixed',
                inset: 0,
                backgroundColor: 'rgba(15, 23, 42, 0.55)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 10000,
                padding: '1rem'
            }}
        >
            <div
                style={{
                    backgroundColor: '#ffffff',
                    borderRadius: '12px',
                    maxWidth: '540px',
                    width: '100%',
                    boxShadow: '0 20px 25px -5px rgba(15, 23, 42, 0.18), 0 8px 10px -6px rgba(15, 23, 42, 0.1)',
                    border: '1px solid #e2e8f0',
                    padding: '1.25rem 1.35rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '1rem',
                    maxHeight: '92vh',
                    overflowY: 'auto'
                }}
            >
                {/* Cabeçalho */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: '0.75rem',
                        borderBottom: '1px solid #f1f5f9',
                        paddingBottom: '0.85rem'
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
                            <CheckCircle2 size={20} />
                        </div>
                        <div>
                            <h2
                                id="modal-registrar-recoleta-title"
                                style={{
                                    margin: 0,
                                    fontSize: '1.05rem',
                                    fontWeight: 700,
                                    color: '#0f172a'
                                }}
                            >
                                Registrar coleta da recoleta
                            </h2>
                            <p
                                style={{
                                    margin: '0.15rem 0 0 0',
                                    fontSize: '0.82rem',
                                    color: '#64748b'
                                }}
                            >
                                Informe a data e hora em que a nova amostra foi coletada
                            </p>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={handleClose}
                        disabled={submitting}
                        title="Fechar"
                        style={{
                            border: 'none',
                            background: 'transparent',
                            color: '#64748b',
                            cursor: submitting ? 'not-allowed' : 'pointer',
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

                {/* Resumo: Paciente, Protocolo, Exame, Motivo e Número da tentativa */}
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
                    <div style={{ gridColumn: '1 / -1', minWidth: 0 }}>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Paciente
                        </span>
                        <strong style={{ color: '#0f172a', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {target.patientName}
                            {target.patientCode ? ` (Cód. ${target.patientCode})` : ''}
                        </strong>
                    </div>

                    <div>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Protocolo
                        </span>
                        <strong style={{ color: '#1d4ed8' }}>
                            {target.protocolDisplay}
                        </strong>
                    </div>

                    <div>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Número da tentativa
                        </span>
                        <strong style={{ color: '#b45309' }}>
                            {target.attemptDisplay}
                        </strong>
                    </div>

                    <div style={{ gridColumn: '1 / -1', minWidth: 0 }}>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Exame
                        </span>
                        <strong style={{ color: '#0f172a', display: 'block' }}>
                            {examDisplay}
                        </strong>
                    </div>

                    <div style={{ gridColumn: '1 / -1', minWidth: 0 }}>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Motivo da recoleta
                        </span>
                        <span style={{ color: '#1e293b', fontWeight: 500, display: 'block' }}>
                            {target.reasonText}
                        </span>
                        {target.notesText && (
                            <span style={{ color: '#64748b', fontSize: '0.78rem', display: 'block', marginTop: '2px' }}>
                                Obs. da solicitação: {target.notesText}
                            </span>
                        )}
                    </div>
                </div>

                {/* Informação de retorno do exame para PENDENTE */}
                <div
                    style={{
                        backgroundColor: '#eff6ff',
                        border: '1px solid #bfdbfe',
                        borderRadius: '8px',
                        padding: '0.7rem 0.85rem',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '0.6rem',
                        color: '#1e40af',
                        fontSize: '0.82rem',
                        lineHeight: 1.45
                    }}
                >
                    <Info size={17} style={{ flexShrink: 0, marginTop: '1px', color: '#2563eb' }} />
                    <div>
                        Após confirmar o registro desta coleta, o exame retornará ao status <strong>PENDENTE</strong> para nova digitação de resultados, mantendo o protocolo atual.
                    </div>
                </div>

                {/* Formulário */}
                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.75rem' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                            <label
                                htmlFor="registrar-recoleta-date"
                                style={{ fontSize: '0.83rem', fontWeight: 600, color: '#334155' }}
                            >
                                Data da coleta <span style={{ color: '#dc2626' }}>*</span>
                            </label>
                            <input
                                id="registrar-recoleta-date"
                                ref={dateInputRef}
                                type="date"
                                required
                                value={collectionDate}
                                onChange={(e) => {
                                    setCollectionDate(e.target.value);
                                    if (errorMsg && !versionConflictLocked) setErrorMsg(null);
                                }}
                                disabled={submitting || versionConflictLocked}
                                style={{
                                    width: '100%',
                                    height: '38px',
                                    padding: '0 0.7rem',
                                    borderRadius: '8px',
                                    border: '1px solid #cbd5e1',
                                    backgroundColor: (submitting || versionConflictLocked) ? '#f8fafc' : '#ffffff',
                                    color: '#0f172a',
                                    fontSize: '0.88rem',
                                    outline: 'none',
                                    boxSizing: 'border-box'
                                }}
                            />
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                            <label
                                htmlFor="registrar-recoleta-time"
                                style={{ fontSize: '0.83rem', fontWeight: 600, color: '#334155' }}
                            >
                                Hora da coleta <span style={{ color: '#dc2626' }}>*</span>
                            </label>
                            <input
                                id="registrar-recoleta-time"
                                type="time"
                                required
                                value={collectionTime}
                                onChange={(e) => {
                                    setCollectionTime(e.target.value);
                                    if (errorMsg && !versionConflictLocked) setErrorMsg(null);
                                }}
                                disabled={submitting || versionConflictLocked}
                                style={{
                                    width: '100%',
                                    height: '38px',
                                    padding: '0 0.7rem',
                                    borderRadius: '8px',
                                    border: '1px solid #cbd5e1',
                                    backgroundColor: (submitting || versionConflictLocked) ? '#f8fafc' : '#ffffff',
                                    color: '#0f172a',
                                    fontSize: '0.88rem',
                                    outline: 'none',
                                    boxSizing: 'border-box'
                                }}
                            />
                        </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <label
                                htmlFor="registrar-recoleta-notes"
                                style={{ fontSize: '0.83rem', fontWeight: 600, color: '#334155' }}
                            >
                                Observações <span style={{ color: '#64748b', fontWeight: 400 }}>(opcional)</span>
                            </label>
                            <span style={{ fontSize: '0.74rem', color: '#64748b' }}>
                                {notes.length}/500
                            </span>
                        </div>
                        <textarea
                            id="registrar-recoleta-notes"
                            rows={3}
                            maxLength={500}
                            placeholder="Observações sobre a nova coleta realizada..."
                            value={notes}
                            onChange={(e) => {
                                setNotes(e.target.value);
                                if (errorMsg && !versionConflictLocked) setErrorMsg(null);
                            }}
                            disabled={submitting || versionConflictLocked}
                            style={{
                                width: '100%',
                                padding: '0.55rem 0.75rem',
                                borderRadius: '8px',
                                border: '1px solid #cbd5e1',
                                backgroundColor: (submitting || versionConflictLocked) ? '#f8fafc' : '#ffffff',
                                color: '#0f172a',
                                fontSize: '0.87rem',
                                resize: 'vertical',
                                minHeight: '72px',
                                outline: 'none',
                                fontFamily: 'inherit',
                                boxSizing: 'border-box'
                            }}
                        />
                    </div>

                    {errorMsg && (
                        <div
                            role="alert"
                            style={{
                                backgroundColor: '#fef2f2',
                                border: '1px solid #fecaca',
                                borderRadius: '8px',
                                padding: '0.65rem 0.8rem',
                                color: '#b91c1c',
                                fontSize: '0.82rem',
                                fontWeight: 500,
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: '0.5rem',
                                lineHeight: 1.4
                            }}
                        >
                            <AlertCircle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
                            <span>{errorMsg}</span>
                        </div>
                    )}

                    {/* Rodapé */}
                    <div
                        style={{
                            display: 'flex',
                            justifyContent: 'flex-end',
                            alignItems: 'center',
                            gap: '0.6rem',
                            paddingTop: '0.4rem',
                            borderTop: '1px solid #f1f5f9'
                        }}
                    >
                        <button
                            type="button"
                            onClick={handleClose}
                            disabled={submitting}
                            style={{
                                height: '38px',
                                padding: '0 1rem',
                                borderRadius: '8px',
                                border: '1px solid #cbd5e1',
                                backgroundColor: '#ffffff',
                                color: '#334155',
                                fontSize: '0.85rem',
                                fontWeight: 600,
                                cursor: submitting ? 'not-allowed' : 'pointer'
                            }}
                        >
                            {versionConflictLocked ? 'Fechar' : 'Cancelar'}
                        </button>

                        <button
                            type="submit"
                            disabled={isConfirmDisabled}
                            style={{
                                height: '38px',
                                padding: '0 1.1rem',
                                borderRadius: '8px',
                                border: 'none',
                                backgroundColor: isConfirmDisabled ? '#cbd5e1' : '#2563eb',
                                color: '#ffffff',
                                fontSize: '0.85rem',
                                fontWeight: 600,
                                cursor: isConfirmDisabled ? 'not-allowed' : 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '0.4rem',
                                minWidth: '170px'
                            }}
                        >
                            {submitting ? <Loader2 size={15} className="animate-spin spin" /> : <CheckCircle2 size={15} />}
                            {submitting ? 'Registrando...' : 'Confirmar coleta'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );

    if (typeof document !== 'undefined') {
        return createPortal(modalNode, document.body);
    }

    return modalNode;
};

const EncerrarRecoletaModal = ({
    isOpen,
    target,
    canClose,
    onClose,
    onSuccess
}) => {
    const featureEnabled = isRecoletaManagementEnabled();

    const [reason, setReason] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [errorMsg, setErrorMsg] = useState(null);
    const [versionConflictLocked, setVersionConflictLocked] = useState(false);

    const submittingLockRef = useRef(false);
    const reasonRef = useRef(null);

    useEffect(() => {
        if (!isOpen || !featureEnabled) return;
        setReason('');
        setSubmitting(false);
        setErrorMsg(null);
        setVersionConflictLocked(false);
        submittingLockRef.current = false;

        const timer = setTimeout(() => {
            if (reasonRef.current) reasonRef.current.focus();
        }, 30);

        return () => clearTimeout(timer);
    }, [isOpen, featureEnabled, target?.recollectionId]);

    useEffect(() => {
        if (!isOpen || !featureEnabled) return;
        const handleKeyDown = (e) => {
            if (e.key === 'Escape' && !submittingLockRef.current) {
                e.preventDefault();
                e.stopPropagation();
                onClose?.();
            }
        };
        window.addEventListener('keydown', handleKeyDown, true);
        return () => window.removeEventListener('keydown', handleKeyDown, true);
    }, [isOpen, featureEnabled, onClose]);

    if (!featureEnabled || !isOpen || !target) {
        return null;
    }

    const hasValidExpectedVersion =
        target.hasCollectionVersion === true &&
        typeof target.expectedCollectionVersion === 'number' &&
        Number.isInteger(target.expectedCollectionVersion) &&
        target.expectedCollectionVersion >= 0;

    const isPendingRecord = String(target.status || '').trim().toUpperCase() === 'PENDENTE';
    const trimmedReason = reason.trim();

    const handleClose = () => {
        if (submittingLockRef.current || submitting) return;
        onClose?.();
    };

    const handleSubmit = async (e) => {
        if (e) e.preventDefault();
        if (submittingLockRef.current || submitting || versionConflictLocked) return;

        setErrorMsg(null);

        if (!canClose) {
            setErrorMsg('Seu perfil não possui permissão para encerrar recoleta.');
            return;
        }

        if (!isPendingRecord) {
            setErrorMsg('Somente recoletas com status PENDENTE podem ser encerradas.');
            return;
        }

        if (!target.recollectionId) {
            setErrorMsg('Não foi possível identificar o registro da recoleta. Atualize a listagem e tente novamente.');
            return;
        }

        if (!hasValidExpectedVersion) {
            setErrorMsg('A versão da coleta não está disponível neste registro. Atualize a listagem antes de confirmar.');
            return;
        }

        if (trimmedReason.length < 5) {
            setErrorMsg('A justificativa é obrigatória e deve conter no mínimo 5 caracteres.');
            return;
        }

        if (trimmedReason.length > 500) {
            setErrorMsg('A justificativa não pode exceder 500 caracteres.');
            return;
        }

        submittingLockRef.current = true;
        setSubmitting(true);

        try {
            await laboratorioRecoletasService.encerrarRecoleta({
                p_recollection_id: target.recollectionId,
                p_expected_collection_version: target.expectedCollectionVersion,
                p_reason: trimmedReason
            });

            await onSuccess?.('Solicitação de recoleta encerrada com sucesso.');
        } catch (err) {
            if (isVersionConflictError(err)) {
                setVersionConflictLocked(true);
            }
            setErrorMsg(
                resolveActionErrorMessage(
                    err,
                    'Não foi possível encerrar a recoleta. Tente novamente.'
                )
            );
        } finally {
            submittingLockRef.current = false;
            setSubmitting(false);
        }
    };

    const examDisplay =
        [target.examCode, target.examName].filter(Boolean).join(' — ') || '---';

    const isConfirmDisabled =
        submitting ||
        versionConflictLocked ||
        trimmedReason.length < 5 ||
        trimmedReason.length > 500;

    const modalNode = (
        <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-encerrar-recoleta-title"
            onClick={(e) => {
                if (e.target === e.currentTarget && !submittingLockRef.current) {
                    handleClose();
                }
            }}
            style={{
                position: 'fixed',
                inset: 0,
                backgroundColor: 'rgba(15, 23, 42, 0.55)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                zIndex: 10000,
                padding: '1rem'
            }}
        >
            <div
                style={{
                    backgroundColor: '#ffffff',
                    borderRadius: '12px',
                    maxWidth: '540px',
                    width: '100%',
                    boxShadow: '0 20px 25px -5px rgba(15, 23, 42, 0.18), 0 8px 10px -6px rgba(15, 23, 42, 0.1)',
                    border: '1px solid #e2e8f0',
                    padding: '1.25rem 1.35rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '1rem',
                    maxHeight: '92vh',
                    overflowY: 'auto'
                }}
            >
                {/* Cabeçalho */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'space-between',
                        gap: '0.75rem',
                        borderBottom: '1px solid #f1f5f9',
                        paddingBottom: '0.85rem'
                    }}
                >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <div
                            style={{
                                width: '40px',
                                height: '40px',
                                borderRadius: '10px',
                                backgroundColor: '#fef2f2',
                                color: '#dc2626',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0
                            }}
                        >
                            <XCircle size={20} />
                        </div>
                        <div>
                            <h2
                                id="modal-encerrar-recoleta-title"
                                style={{
                                    margin: 0,
                                    fontSize: '1.05rem',
                                    fontWeight: 700,
                                    color: '#0f172a'
                                }}
                            >
                                Encerrar solicitação de recoleta
                            </h2>
                            <p
                                style={{
                                    margin: '0.15rem 0 0 0',
                                    fontSize: '0.82rem',
                                    color: '#64748b'
                                }}
                            >
                                Confira os dados da solicitação e informe a justificativa
                            </p>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={handleClose}
                        disabled={submitting}
                        title="Fechar"
                        style={{
                            border: 'none',
                            background: 'transparent',
                            color: '#64748b',
                            cursor: submitting ? 'not-allowed' : 'pointer',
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

                {/* Resumo da Solicitação */}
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
                    <div style={{ gridColumn: '1 / -1', minWidth: 0 }}>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Paciente
                        </span>
                        <strong style={{ color: '#0f172a', display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {target.patientName}
                            {target.patientCode ? ` (Cód. ${target.patientCode})` : ''}
                        </strong>
                    </div>

                    <div>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Protocolo
                        </span>
                        <strong style={{ color: '#1d4ed8' }}>
                            {target.protocolDisplay}
                        </strong>
                    </div>

                    <div>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Tentativa / Solicitação
                        </span>
                        <strong style={{ color: '#0f172a' }}>
                            {target.attemptDisplay} • {target.requestedAtDisplay}
                        </strong>
                    </div>

                    <div style={{ gridColumn: '1 / -1', minWidth: 0 }}>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Exame
                        </span>
                        <strong style={{ color: '#0f172a', display: 'block' }}>
                            {examDisplay}
                        </strong>
                    </div>

                    <div style={{ gridColumn: '1 / -1', minWidth: 0 }}>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Origem / Motivo da solicitação
                        </span>
                        <span style={{ color: '#1e293b', fontWeight: 500, display: 'block' }}>
                            {target.originInfo?.primary ? `${target.originInfo.primary} — ` : ''}
                            {target.reasonText}
                        </span>
                        {target.notesText && (
                            <span style={{ color: '#64748b', fontSize: '0.78rem', display: 'block', marginTop: '2px' }}>
                                Obs. da solicitação: {target.notesText}
                            </span>
                        )}
                    </div>
                </div>

                {/* Aviso: somente o exame afetado será cancelado */}
                <div
                    style={{
                        backgroundColor: '#fffbeb',
                        border: '1px solid #fde68a',
                        borderRadius: '8px',
                        padding: '0.7rem 0.85rem',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '0.6rem',
                        color: '#92400e',
                        fontSize: '0.82rem',
                        lineHeight: 1.45
                    }}
                >
                    <AlertTriangle size={17} style={{ flexShrink: 0, marginTop: '1px', color: '#d97706' }} />
                    <div>
                        <strong>Atenção:</strong> Ao encerrar esta recoleta, <strong>somente o exame afetado será cancelado</strong>. O atendimento e os demais exames do protocolo permanecerão inalterados.
                    </div>
                </div>

                {/* Formulário */}
                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <label
                                htmlFor="encerrar-recoleta-reason"
                                style={{ fontSize: '0.83rem', fontWeight: 600, color: '#334155' }}
                            >
                                Justificativa do encerramento <span style={{ color: '#dc2626' }}>*</span>
                            </label>
                            <span style={{ fontSize: '0.74rem', color: '#64748b' }}>
                                {trimmedReason.length}/500 (mín. 5)
                            </span>
                        </div>
                        <textarea
                            id="encerrar-recoleta-reason"
                            ref={reasonRef}
                            rows={3}
                            maxLength={500}
                            required
                            placeholder="Descreva o motivo do encerramento da recoleta (entre 5 e 500 caracteres)..."
                            value={reason}
                            onChange={(e) => {
                                setReason(e.target.value);
                                if (errorMsg && !versionConflictLocked) setErrorMsg(null);
                            }}
                            disabled={submitting || versionConflictLocked}
                            style={{
                                width: '100%',
                                padding: '0.55rem 0.75rem',
                                borderRadius: '8px',
                                border: '1px solid #cbd5e1',
                                backgroundColor: (submitting || versionConflictLocked) ? '#f8fafc' : '#ffffff',
                                color: '#0f172a',
                                fontSize: '0.87rem',
                                resize: 'vertical',
                                minHeight: '78px',
                                outline: 'none',
                                fontFamily: 'inherit',
                                boxSizing: 'border-box'
                            }}
                        />
                    </div>

                    {errorMsg && (
                        <div
                            role="alert"
                            style={{
                                backgroundColor: '#fef2f2',
                                border: '1px solid #fecaca',
                                borderRadius: '8px',
                                padding: '0.65rem 0.8rem',
                                color: '#b91c1c',
                                fontSize: '0.82rem',
                                fontWeight: 500,
                                display: 'flex',
                                alignItems: 'flex-start',
                                gap: '0.5rem',
                                lineHeight: 1.4
                            }}
                        >
                            <AlertCircle size={16} style={{ flexShrink: 0, marginTop: '1px' }} />
                            <span>{errorMsg}</span>
                        </div>
                    )}

                    {/* Rodapé */}
                    <div
                        style={{
                            display: 'flex',
                            justifyContent: 'flex-end',
                            alignItems: 'center',
                            gap: '0.6rem',
                            paddingTop: '0.4rem',
                            borderTop: '1px solid #f1f5f9'
                        }}
                    >
                        <button
                            type="button"
                            onClick={handleClose}
                            disabled={submitting}
                            style={{
                                height: '38px',
                                padding: '0 1rem',
                                borderRadius: '8px',
                                border: '1px solid #cbd5e1',
                                backgroundColor: '#ffffff',
                                color: '#334155',
                                fontSize: '0.85rem',
                                fontWeight: 600,
                                cursor: submitting ? 'not-allowed' : 'pointer'
                            }}
                        >
                            {versionConflictLocked ? 'Fechar' : 'Cancelar'}
                        </button>

                        <button
                            type="submit"
                            disabled={isConfirmDisabled}
                            style={{
                                height: '38px',
                                padding: '0 1.1rem',
                                borderRadius: '8px',
                                border: 'none',
                                backgroundColor: isConfirmDisabled ? '#cbd5e1' : '#dc2626',
                                color: '#ffffff',
                                fontSize: '0.85rem',
                                fontWeight: 600,
                                cursor: isConfirmDisabled ? 'not-allowed' : 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '0.4rem',
                                minWidth: '175px'
                            }}
                        >
                            {submitting ? <Loader2 size={15} className="animate-spin spin" /> : <XCircle size={15} />}
                            {submitting ? 'Encerrando...' : 'Confirmar encerramento'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );

    if (typeof document !== 'undefined') {
        return createPortal(modalNode, document.body);
    }

    return modalNode;
};

const GerenciarRecoletas = ({
    tenantId,
    patientId = null,
    userRole,
    isSuperAdmin = false,
    authLoading = false,
    onRegistrarColeta = null,
    onAbrirHistorico = null,
    onEncerrarRecoleta = null
}) => {
    const featureEnabled = isRecoletaManagementEnabled();

    const [activeStatus, setActiveStatus] = useState('PENDENTE');
    const [items, setItems] = useState([]);
    const [loading, setLoading] = useState(false);
    const [errorMsg, setErrorMsg] = useState(null);
    const [currentOffset, setCurrentOffset] = useState(0);
    const [nextOffset, setNextOffset] = useState(0);
    const [hasMore, setHasMore] = useState(false);
    const [offsetHistory, setOffsetHistory] = useState([]);
    const [feedbackMsg, setFeedbackMsg] = useState(null);
    const [registrarTarget, setRegistrarTarget] = useState(null);
    const [encerrarTarget, setEncerrarTarget] = useState(null);
    const [historicoTarget, setHistoricoTarget] = useState(null);

    const requestIdRef = useRef(0);
    const activeStatusRef = useRef('PENDENTE');
    const feedbackTimerRef = useRef(null);

    const normalizedRole = isSuperAdmin
        ? 'SUPERADMIN'
        : String(userRole || 'VISUALIZADOR').trim().toUpperCase();

    const canRegisterRecoleta =
        Boolean(isSuperAdmin) || ROLES_CAN_REGISTER_RECOLETA.has(normalizedRole);
    const canCloseRecoleta =
        Boolean(isSuperAdmin) || ROLES_CAN_CLOSE_RECOLETA.has(normalizedRole);

    const carregarPagina = useCallback(
        async ({ statusToLoad, offsetToLoad, nextHistory }) => {
            if (!featureEnabled) return;
            if (authLoading) return;

            if (!tenantId) {
                setItems([]);
                setHasMore(false);
                setNextOffset(0);
                setErrorMsg('Não foi possível identificar o tenant ativo para consultar as recoletas.');
                return;
            }

            const reqId = ++requestIdRef.current;
            setLoading(true);
            setErrorMsg(null);

            try {
                const rawData = await laboratorioRecoletasService.listarRecoletas({
                    p_tenant_id: tenantId,
                    p_status: statusToLoad,
                    p_patient_id: patientId,
                    p_attendance_exam_id: null,
                    p_offset: offsetToLoad,
                    p_limit: PAGE_SIZE
                });

                if (reqId !== requestIdRef.current || activeStatusRef.current !== statusToLoad) {
                    return;
                }

                const parsed = parseListRecoletasResponse(rawData, offsetToLoad);

                if (parsed.items.length === 0 && offsetToLoad > 0) {
                    const fallbackOffset =
                        nextHistory.length > 0 ? nextHistory[nextHistory.length - 1] : 0;
                    const fallbackHistory =
                        nextHistory.length > 0 ? nextHistory.slice(0, -1) : [];
                    return carregarPagina({
                        statusToLoad,
                        offsetToLoad: fallbackOffset,
                        nextHistory: fallbackHistory
                    });
                }

                setItems(parsed.items);
                setHasMore(parsed.hasMore);
                setNextOffset(parsed.nextOffset);
                setCurrentOffset(offsetToLoad);
                setOffsetHistory(nextHistory);
            } catch (err) {
                if (reqId !== requestIdRef.current || activeStatusRef.current !== statusToLoad) {
                    return;
                }
                console.error('[GerenciarRecoletas] Erro ao listar recoletas:', err);
                const code = String(err?.code || '').toUpperCase();
                if (code === '42501') {
                    setErrorMsg('Consulta de recoletas indisponível para o perfil atual ou ainda desabilitada no banco.');
                } else {
                    setErrorMsg(err?.message || 'Não foi possível carregar as recoletas. Tente novamente.');
                }
                setItems([]);
                setHasMore(false);
            } finally {
                if (reqId === requestIdRef.current) {
                    setLoading(false);
                }
            }
        },
        [featureEnabled, authLoading, tenantId, patientId]
    );

    useEffect(() => {
        if (!featureEnabled || authLoading) return;
        activeStatusRef.current = activeStatus;
        carregarPagina({
            statusToLoad: activeStatus,
            offsetToLoad: 0,
            nextHistory: []
        });
    }, [featureEnabled, authLoading, tenantId, activeStatus, carregarPagina]);

    useEffect(() => {
        return () => {
            requestIdRef.current += 1;
            if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
        };
    }, []);

    if (!featureEnabled) {
        return null;
    }

    const showSuccessFeedback = (message) => {
        if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
        setFeedbackMsg({ type: 'success', text: message });
        feedbackTimerRef.current = setTimeout(() => {
            setFeedbackMsg(null);
        }, 5000);
    };

    const handleTabChange = (newStatus) => {
        if (newStatus === activeStatus) return;
        setFeedbackMsg(null);
        setRegistrarTarget(null);
        setEncerrarTarget(null);
        setHistoricoTarget(null);
        activeStatusRef.current = newStatus;
        setActiveStatus(newStatus);
        setItems([]);
        setHasMore(false);
        setCurrentOffset(0);
        setNextOffset(0);
        setOffsetHistory([]);
    };

    const handleRefresh = () => {
        if (loading) return;
        carregarPagina({
            statusToLoad: activeStatus,
            offsetToLoad: currentOffset,
            nextHistory: offsetHistory
        });
    };

    const handleNextPage = () => {
        if (loading || !hasMore) return;
        carregarPagina({
            statusToLoad: activeStatus,
            offsetToLoad: nextOffset,
            nextHistory: [...offsetHistory, currentOffset]
        });
    };

    const handlePreviousPage = () => {
        if (loading || offsetHistory.length === 0) return;
        const previousOffset = offsetHistory[offsetHistory.length - 1];
        const remainingHistory = offsetHistory.slice(0, -1);
        carregarPagina({
            statusToLoad: activeStatus,
            offsetToLoad: previousOffset,
            nextHistory: remainingHistory
        });
    };

    const handleRegistrarClick = (item) => {
        if (!featureEnabled || !canRegisterRecoleta) return;
        const itemStatus = String(item?.status || activeStatus).trim().toUpperCase();
        if (itemStatus !== 'PENDENTE') return;

        if (typeof onRegistrarColeta === 'function') {
            onRegistrarColeta(item);
            return;
        }

        const snapshot = buildRecoletaModalSnapshot(item, activeStatus);
        if (!snapshot) return;
        setEncerrarTarget(null);
        setHistoricoTarget(null);
        setRegistrarTarget(snapshot);
    };

    const handleHistoricoClick = (item) => {
        if (!featureEnabled) return;

        if (typeof onAbrirHistorico === 'function') {
            onAbrirHistorico(item);
            return;
        }

        const target = buildHistoricoTarget(item);
        if (!target) return;
        setRegistrarTarget(null);
        setEncerrarTarget(null);
        setHistoricoTarget(target);
    };

    const handleEncerrarClick = (item) => {
        if (!featureEnabled || !canCloseRecoleta) return;
        const itemStatus = String(item?.status || activeStatus).trim().toUpperCase();
        if (itemStatus !== 'PENDENTE') return;

        if (typeof onEncerrarRecoleta === 'function') {
            onEncerrarRecoleta(item);
            return;
        }

        const snapshot = buildRecoletaModalSnapshot(item, activeStatus);
        if (!snapshot) return;
        setRegistrarTarget(null);
        setHistoricoTarget(null);
        setEncerrarTarget(snapshot);
    };

    const handleModalActionSuccess = async (successText) => {
        setRegistrarTarget(null);
        setEncerrarTarget(null);
        showSuccessFeedback(successText);
        await carregarPagina({
            statusToLoad: activeStatusRef.current,
            offsetToLoad: currentOffset,
            nextHistory: offsetHistory
        });
    };

    const activeTabConfig =
        RECOLETA_TABS.find((t) => t.key === activeStatus) || RECOLETA_TABS[0];
    const currentPageNumber = offsetHistory.length + 1;

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {/* Barra Superior: Sub-abas de Status + Atualização */}
            <div
                className="lab-card"
                style={{
                    padding: '0.75rem 1rem',
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '0.75rem'
                }}
            >
                <div
                    role="tablist"
                    aria-label="Status das recoletas"
                    style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                        backgroundColor: '#f1f5f9',
                        padding: '0.28rem',
                        borderRadius: '8px'
                    }}
                >
                    {RECOLETA_TABS.map((tab) => {
                        const isActive = activeStatus === tab.key;
                        return (
                            <button
                                key={tab.key}
                                type="button"
                                role="tab"
                                aria-selected={isActive}
                                onClick={() => handleTabChange(tab.key)}
                                style={{
                                    border: 'none',
                                    borderRadius: '6px',
                                    padding: '0.45rem 0.95rem',
                                    fontSize: '0.86rem',
                                    fontWeight: isActive ? 700 : 600,
                                    color: isActive ? '#1d4ed8' : '#475569',
                                    backgroundColor: isActive ? '#ffffff' : 'transparent',
                                    boxShadow: isActive ? '0 1px 2px rgba(15, 23, 42, 0.08)' : 'none',
                                    cursor: 'pointer',
                                    transition: 'all 0.15s ease'
                                }}
                            >
                                {tab.label}
                            </button>
                        );
                    })}
                </div>

                <button
                    type="button"
                    className="lab-btn lab-btn-outline"
                    onClick={handleRefresh}
                    disabled={loading || authLoading}
                    style={{
                        padding: '0.45rem 0.85rem',
                        fontSize: '0.84rem',
                        height: '36px'
                    }}
                    title="Atualizar página atual de recoletas"
                >
                    <RefreshCw size={15} className={loading ? 'spin animate-spin' : ''} />
                    Atualizar
                </button>
            </div>

            {feedbackMsg && (
                <div
                    role="status"
                    style={{
                        padding: '0.75rem 1rem',
                        borderRadius: '8px',
                        backgroundColor: '#ecfdf5',
                        border: '1px solid #a7f3d0',
                        color: '#047857',
                        fontSize: '0.87rem',
                        fontWeight: 600,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.55rem'
                    }}
                >
                    <CheckCircle2 size={17} style={{ flexShrink: 0 }} />
                    <span>{feedbackMsg.text}</span>
                </div>
            )}

            {errorMsg && (
                <div
                    role="alert"
                    style={{
                        padding: '0.9rem 1rem',
                        borderRadius: '10px',
                        backgroundColor: '#fef2f2',
                        border: '1px solid #fecaca',
                        color: '#b91c1c',
                        fontSize: '0.88rem',
                        fontWeight: 500,
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.55rem'
                    }}
                >
                    <AlertCircle size={18} style={{ flexShrink: 0 }} />
                    <span>{errorMsg}</span>
                </div>
            )}

            {/* Listagem / Tabela */}
            <div
                className="lab-card"
                style={{
                    padding: 0,
                    borderRadius: '12px',
                    border: '1px solid #e2e8f0',
                    overflow: 'hidden'
                }}
            >
                {loading || authLoading ? (
                    <div
                        style={{
                            padding: '3rem 1.5rem',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '0.65rem',
                            color: '#64748b'
                        }}
                    >
                        <Loader2 size={26} className="spin animate-spin text-primary" />
                        <span style={{ fontSize: '0.92rem', fontWeight: 500 }}>
                            Carregando recoletas...
                        </span>
                    </div>
                ) : items.length === 0 ? (
                    <div
                        style={{
                            padding: '3rem 1.5rem',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '0.5rem',
                            textAlign: 'center'
                        }}
                    >
                        <Inbox size={34} style={{ color: '#94a3b8', marginBottom: '0.25rem' }} />
                        <strong style={{ fontSize: '1rem', color: '#0f172a' }}>
                            {activeTabConfig.emptyTitle}
                        </strong>
                        <p style={{ margin: 0, fontSize: '0.88rem', color: '#64748b', maxWidth: '460px' }}>
                            {activeTabConfig.emptyDescription}
                        </p>
                    </div>
                ) : (
                    <>
                        <div className="lab-table-container" style={{ border: 'none', borderRadius: 0, overflowX: 'auto' }}>
                            <table className="lab-table" style={{ width: '100%', tableLayout: 'fixed', minWidth: '940px', overflowWrap: 'anywhere' }}>
                                <colgroup>
                                    <col style={{ width: '15%' }} />
                                    <col style={{ width: '10%' }} />
                                    <col style={{ width: '12%' }} />
                                    <col style={{ width: '10%' }} />
                                    <col style={{ width: '13%' }} />
                                    <col style={{ width: '12%' }} />
                                    <col style={{ width: '8%' }} />
                                    <col style={{ width: '20%' }} />
                                </colgroup>
                                <thead>
                                    <tr>
                                        <th>Paciente</th>
                                        <th>Protocolo</th>
                                        <th>Exame</th>
                                        <th>Origem</th>
                                        <th>Motivo</th>
                                        <th>Solicitação</th>
                                        <th style={{ textAlign: 'center', whiteSpace: 'nowrap', paddingLeft: '0.25rem', paddingRight: '0.25rem', fontSize: '0.78rem' }}>Tentativa</th>
                                        <th className="text-right">Ações</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {items.map((item, idx) => {
                                        const rowKey =
                                            item.recollection_id ||
                                            item.id ||
                                            `${item.attendance_exam_id || 'row'}-${idx}`;

                                        const patientName =
                                            item.patient_name ??
                                            item.patient_full_name ??
                                            item.full_name ??
                                            item.paciente_nome ??
                                            item.pacienteNome ??
                                            '---';

                                        const patientCode =
                                            item.patient_code ??
                                            item.paciente_codigo ??
                                            item.pacienteCode ??
                                            null;

                                        const rawProtocol =
                                            item.protocol_number ??
                                            item.protocolo ??
                                            item.attendance_protocol ??
                                            '';
                                        const protocolDisplay = rawProtocol
                                            ? formatProtocolDisplay(rawProtocol)
                                            : '---';

                                        const examCode =
                                            item.exam_code ??
                                            item.exame_codigo ??
                                            item.exameCodigo ??
                                            '';
                                        const examName =
                                            item.exam_name ??
                                            item.exame_nome ??
                                            item.exameNome ??
                                            '';

                                        const originInfo = resolveOriginDisplay(item);

                                        const reasonText =
                                            item.reason ??
                                            item.request_reason ??
                                            item.recollection_reason ??
                                            item.motivo ??
                                            '---';

                                        const notesText =
                                            item.notes ??
                                            item.request_notes ??
                                            null;

                                        const requestedAtDisplay = formatDateTimeBr(
                                            item.requested_at ??
                                                item.request_date ??
                                                item.created_at ??
                                                item.solicitado_em
                                        );

                                        const attemptDisplay = resolveAttemptDisplay(item);

                                        const itemStatusUpper = String(
                                            item.status || activeStatus
                                        )
                                            .trim()
                                            .toUpperCase();
                                        const isPendingRow = itemStatusUpper === 'PENDENTE';

                                        return (
                                            <tr key={rowKey}>
                                                <td style={{ maxWidth: '230px' }}>
                                                    <div style={{ fontWeight: 600, color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={patientName}>
                                                        {patientName}
                                                    </div>
                                                    <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '2px' }}>
                                                        Cód.: <strong style={{ color: '#334155' }}>{patientCode || '---'}</strong>
                                                    </div>
                                                </td>

                                                <td style={{ whiteSpace: 'nowrap' }}>
                                                    <span
                                                        style={{
                                                            backgroundColor: '#eff6ff',
                                                            color: '#1d4ed8',
                                                            border: '1px solid #bfdbfe',
                                                            borderRadius: '6px',
                                                            padding: '2px 8px',
                                                            fontSize: '0.8rem',
                                                            fontWeight: 700
                                                        }}
                                                    >
                                                        {protocolDisplay}
                                                    </span>
                                                </td>

                                                <td style={{ maxWidth: '220px' }}>
                                                    <div style={{ fontWeight: 600, color: '#0f172a' }}>
                                                        {examCode || '---'}
                                                    </div>
                                                    {examName && (
                                                        <div
                                                            style={{
                                                                fontSize: '0.78rem',
                                                                color: '#64748b',
                                                                overflow: 'hidden',
                                                                textOverflow: 'ellipsis',
                                                                whiteSpace: 'nowrap'
                                                            }}
                                                            title={examName}
                                                        >
                                                            {examName}
                                                        </div>
                                                    )}
                                                </td>

                                                <td style={{ maxWidth: '170px' }}>
                                                    <div style={{ fontSize: '0.85rem', color: '#1e293b', fontWeight: 500 }}>
                                                        {originInfo.primary}
                                                    </div>
                                                    {originInfo.secondary && (
                                                        <div style={{ fontSize: '0.74rem', color: '#64748b', marginTop: '2px' }}>
                                                            {originInfo.secondary}
                                                        </div>
                                                    )}
                                                </td>

                                                <td style={{ maxWidth: '240px' }}>
                                                    <div
                                                        style={{
                                                            fontSize: '0.85rem',
                                                            color: '#1e293b',
                                                            overflow: 'hidden',
                                                            textOverflow: 'ellipsis',
                                                            display: '-webkit-box',
                                                            WebkitLineClamp: 2,
                                                            WebkitBoxOrient: 'vertical'
                                                        }}
                                                        title={notesText ? `${reasonText} — Obs.: ${notesText}` : reasonText}
                                                    >
                                                        {reasonText}
                                                    </div>
                                                    {notesText && (
                                                        <div
                                                            style={{
                                                                fontSize: '0.75rem',
                                                                color: '#64748b',
                                                                marginTop: '2px',
                                                                overflow: 'hidden',
                                                                textOverflow: 'ellipsis',
                                                                whiteSpace: 'nowrap'
                                                            }}
                                                            title={notesText}
                                                        >
                                                            Obs.: {notesText}
                                                        </div>
                                                    )}
                                                </td>

                                                <td style={{ fontSize: '0.84rem', color: '#334155' }}>
                                                    {requestedAtDisplay}
                                                </td>

                                                <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                                                    <span className="lab-badge lab-badge-warning">
                                                        {attemptDisplay}
                                                    </span>
                                                </td>

                                                <td className="text-right">
                                                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: '0.3rem', minWidth: 0 }}>
                                                        {isPendingRow && canRegisterRecoleta && (
                                                            <button
                                                                type="button"
                                                                className="lab-btn lab-btn-primary"
                                                                onClick={() => handleRegistrarClick(item)}
                                                                style={{
                                                                    padding: '0.32rem 0.45rem',
                                                                    fontSize: '0.78rem',
                                                                    borderRadius: '6px',
                                                                    gap: '0.25rem',
                                                                    flex: '0 0 auto',
                                                                    minWidth: 0,
                                                                    whiteSpace: 'nowrap'
                                                                }}
                                                                title="Registrar realização da nova coleta"
                                                                aria-label="Registrar coleta"
                                                            >
                                                                <CheckCircle2 size={13} />
                                                                Coletar
                                                            </button>
                                                        )}

                                                        <button
                                                            type="button"
                                                            className="lab-btn lab-btn-outline"
                                                            onClick={() => handleHistoricoClick(item)}
                                                            style={{
                                                                padding: '0.32rem 0.45rem',
                                                                fontSize: '0.78rem',
                                                                borderRadius: '6px',
                                                                gap: '0.25rem',
                                                                flex: '0 0 auto',
                                                                minWidth: 0,
                                                                whiteSpace: 'nowrap'
                                                            }}
                                                            title="Consultar histórico de tentativas deste exame"
                                                        >
                                                            <History size={13} />
                                                            Histórico
                                                        </button>

                                                        {isPendingRow && canCloseRecoleta && (
                                                            <button
                                                                type="button"
                                                                className="lab-btn lab-btn-danger"
                                                                onClick={() => handleEncerrarClick(item)}
                                                                style={{
                                                                    width: '30px',
                                                                    height: '30px',
                                                                    minWidth: '30px',
                                                                    flex: '0 0 30px',
                                                                    padding: 0,
                                                                    borderRadius: '6px'
                                                                }}
                                                                title="Encerrar solicitação de recoleta"
                                                                aria-label="Encerrar solicitação de recoleta"
                                                            >
                                                                <XCircle size={15} aria-hidden="true" />
                                                            </button>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>

                        {/* Rodapé de Paginação (50 por página, sem contadores globais) */}
                        <div
                            style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '0.75rem 1rem',
                                borderTop: '1px solid #e2e8f0',
                                backgroundColor: '#f8fafc',
                                flexWrap: 'wrap',
                                gap: '0.75rem'
                            }}
                        >
                            <span style={{ fontSize: '0.82rem', color: '#64748b', fontWeight: 500 }}>
                                Página {currentPageNumber} • Exibindo {items.length}{' '}
                                {items.length === 1 ? 'registro nesta página' : 'registros nesta página'}
                            </span>

                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem' }}>
                                <button
                                    type="button"
                                    className="lab-btn lab-btn-outline"
                                    onClick={handlePreviousPage}
                                    disabled={loading || offsetHistory.length === 0}
                                    style={{
                                        padding: '0.35rem 0.75rem',
                                        fontSize: '0.82rem',
                                        opacity: offsetHistory.length === 0 ? 0.55 : 1,
                                        cursor: offsetHistory.length === 0 ? 'not-allowed' : 'pointer'
                                    }}
                                >
                                    <ChevronLeft size={15} />
                                    Anterior
                                </button>

                                <button
                                    type="button"
                                    className="lab-btn lab-btn-outline"
                                    onClick={handleNextPage}
                                    disabled={loading || !hasMore}
                                    style={{
                                        padding: '0.35rem 0.75rem',
                                        fontSize: '0.82rem',
                                        opacity: !hasMore ? 0.55 : 1,
                                        cursor: !hasMore ? 'not-allowed' : 'pointer'
                                    }}
                                >
                                    Próxima
                                    <ChevronRight size={15} />
                                </button>
                            </div>
                        </div>
                    </>
                )}
            </div>
            {featureEnabled && (
                <>
                    <RegistrarRecoletaModal
                        isOpen={Boolean(registrarTarget)}
                        target={registrarTarget}
                        canRegister={canRegisterRecoleta}
                        onClose={() => setRegistrarTarget(null)}
                        onSuccess={handleModalActionSuccess}
                    />

                    <EncerrarRecoletaModal
                        isOpen={Boolean(encerrarTarget)}
                        target={encerrarTarget}
                        canClose={canCloseRecoleta}
                        onClose={() => setEncerrarTarget(null)}
                        onSuccess={handleModalActionSuccess}
                    />

                    <ModalHistoricoRecoletas
                        isOpen={Boolean(historicoTarget)}
                        onClose={() => setHistoricoTarget(null)}
                        tenantId={tenantId}
                        attendanceExamId={historicoTarget?.attendanceExamId}
                        examContext={historicoTarget?.examContext}
                    />
                </>
            )}
        </div>
    );
};

export default GerenciarRecoletas;
