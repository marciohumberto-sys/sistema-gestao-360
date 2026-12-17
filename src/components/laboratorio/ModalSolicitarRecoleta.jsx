import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { RotateCcw, AlertTriangle, AlertCircle, Loader2, X } from 'lucide-react';
import { laboratorioRecoletasService } from '../../services/api/laboratorioRecoletas.service';

export const isLabRecoletaEnabled = () =>
    import.meta.env.VITE_LAB_RECOLETA_ENABLED === 'true';

const ALLOWED_EXAM_STATUSES = new Set(['PENDENTE', 'DIGITADO']);

const BLOCKED_RECOLLECTION_STATUSES = new Set([
    'AGUARDANDO_RECOLETA',
    'RECOLETA_SOLICITADA',
    'EM_RECOLETA',
    'RECOLETA_PENDENTE',
    'SOLICITADA',
    'PENDING',
    'OPEN'
]);

export const RECOLETA_ORIGIN_STAGES = Object.freeze({
    RESULTADOS: 'RESULTADOS',
    CONFERENCIA: 'CONFERENCIA'
});

export const RECOLETA_REASONS = Object.freeze([
    {
        code: 'AMOSTRA_INSUFICIENTE',
        label: 'Amostra insuficiente',
        rpcReason: 'Amostra insuficiente'
    },
    {
        code: 'AMOSTRA_HEMOLISADA',
        label: 'Amostra hemolisada',
        rpcReason: 'Amostra hemolisada'
    },
    {
        code: 'AMOSTRA_COAGULADA',
        label: 'Amostra coagulada',
        rpcReason: 'Amostra coagulada'
    },
    {
        code: 'AMOSTRA_INADEQUADA',
        label: 'Amostra inadequada',
        rpcReason: 'Amostra inadequada'
    },
    {
        code: 'FALHA_EQUIPAMENTO',
        label: 'Falha no equipamento com perda da amostra',
        rpcReason: 'Falha no equipamento com perda da amostra'
    },
    {
        code: 'IDENTIFICACAO_CONSERVACAO',
        label: 'Identificação / conservação da amostra',
        rpcReason: 'Problema de identificação ou conservação da amostra'
    },
    {
        code: 'OUTRO',
        label: 'Outro',
        rpcReason: null
    }
]);

export function canExamRequestRecoleta(exam) {
    if (!isLabRecoletaEnabled()) return false;
    if (!exam || typeof exam !== 'object' || !exam.id) return false;

    const resultStatus = String(exam.status || '').trim().toUpperCase();
    if (!ALLOWED_EXAM_STATUSES.has(resultStatus)) {
        return false;
    }

    const requestStatus = String(exam.request_status || exam.requestStatus || '').trim().toUpperCase();
    if (
        requestStatus === 'CANCELADO' ||
        BLOCKED_RECOLLECTION_STATUSES.has(requestStatus)
    ) {
        return false;
    }

    const recollectionStatus = String(
        exam.recollection_status || exam.recollectionStatus || ''
    )
        .trim()
        .toUpperCase();
    if (BLOCKED_RECOLLECTION_STATUSES.has(recollectionStatus)) {
        return false;
    }

    if (
        exam.awaiting_recollection === true ||
        exam.has_pending_recollection === true ||
        exam.has_open_recollection === true
    ) {
        return false;
    }

    return true;
}

function formatCollectionDateDisplay(rawDate) {
    if (!rawDate) return 'Não informada';
    const str = String(rawDate).trim();
    if (!str || str === '-') return 'Não informada';

    if (/^\d{2}\/\d{2}\/\d{4}$/.test(str)) {
        return str;
    }

    const datePart = str.split('T')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
        const [year, month, day] = datePart.split('-');
        return `${day}/${month}/${year}`;
    }

    return str;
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

function resolveRecoletaErrorMessage(err) {
    if (!err) {
        return 'Não foi possível registrar a solicitação de recoleta.';
    }

    if (isVersionConflictError(err)) {
        return 'Este exame foi atualizado por outra operação (divergência na versão da coleta). Nenhuma nova tentativa automática foi realizada. Feche esta janela e recarregue o exame antes de tentar novamente.';
    }

    const code = String(err.code || '').toUpperCase();
    const msgLower = String(err.message || '').toLowerCase();

    if (code === '42501' || msgLower.includes('permiss') || msgLower.includes('permission')) {
        return 'Operação não autorizada para o perfil atual ou serviço de recoleta ainda desabilitado no banco.';
    }

    if (err.message && typeof err.message === 'string' && err.message.trim()) {
        return err.message.trim();
    }

    return 'Não foi possível registrar a solicitação de recoleta. Tente novamente.';
}

const ModalSolicitarRecoleta = ({
    isOpen,
    target,
    onClose,
    onSuccess
}) => {
    const [selectedReasonCode, setSelectedReasonCode] = useState('');
    const [notes, setNotes] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const [errorMsg, setErrorMsg] = useState(null);
    const [versionConflictLocked, setVersionConflictLocked] = useState(false);

    const submittingLockRef = useRef(false);
    const reasonSelectRef = useRef(null);

    const featureEnabled = isLabRecoletaEnabled();

    useEffect(() => {
        if (!isOpen || !featureEnabled) return;
        setSelectedReasonCode('');
        setNotes('');
        setSubmitting(false);
        setErrorMsg(null);
        setVersionConflictLocked(false);
        submittingLockRef.current = false;

        const focusTimer = setTimeout(() => {
            if (reasonSelectRef.current) {
                reasonSelectRef.current.focus();
            }
        }, 30);

        return () => clearTimeout(focusTimer);
    }, [isOpen, featureEnabled, target?.resultId]);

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

    const isOutroSelected = selectedReasonCode === 'OUTRO';
    const maxNotesLength = isOutroSelected ? 492 : 500;
    const trimmedNotes = notes.trim();

    const normalizedOriginStage =
        target.originStage === RECOLETA_ORIGIN_STAGES.CONFERENCIA
            ? RECOLETA_ORIGIN_STAGES.CONFERENCIA
            : target.originStage === RECOLETA_ORIGIN_STAGES.RESULTADOS
                ? RECOLETA_ORIGIN_STAGES.RESULTADOS
                : null;

    const hasValidExpectedVersion =
        target.hasCollectionVersion === true &&
        typeof target.expectedCollectionVersion === 'number' &&
        Number.isInteger(target.expectedCollectionVersion) &&
        target.expectedCollectionVersion >= 0;

    const isStatusAllowed = ALLOWED_EXAM_STATUSES.has(
        String(target.status || '').trim().toUpperCase()
    );

    const handleClose = () => {
        if (submittingLockRef.current || submitting) return;
        onClose?.();
    };

    const handleSubmit = async (e) => {
        if (e) e.preventDefault();
        if (submittingLockRef.current || submitting || versionConflictLocked) return;

        setErrorMsg(null);

        if (!isStatusAllowed) {
            setErrorMsg('A recoleta só pode ser solicitada para exames com status PENDENTE ou DIGITADO.');
            return;
        }

        if (!target.attendanceExamId) {
            setErrorMsg('Não foi possível identificar o exame do atendimento (attendance_exam_id). Recarregue o atendimento e tente novamente.');
            return;
        }

        if (!hasValidExpectedVersion) {
            setErrorMsg('A versão da coleta do exame não está disponível. Recarregue o resultado antes de solicitar a recoleta.');
            return;
        }

        if (!normalizedOriginStage) {
            setErrorMsg('Etapa de origem inválida para solicitação de recoleta.');
            return;
        }

        const reasonOption = RECOLETA_REASONS.find((item) => item.code === selectedReasonCode);
        if (!reasonOption) {
            setErrorMsg('Selecione o motivo da solicitação de recoleta.');
            return;
        }

        if (isOutroSelected && !trimmedNotes) {
            setErrorMsg('As observações são obrigatórias quando o motivo selecionado é "Outro".');
            return;
        }

        if (isOutroSelected && trimmedNotes.length < 5) {
            setErrorMsg('Descreva o motivo em Observações com no mínimo 5 caracteres.');
            return;
        }

        const finalReason = isOutroSelected
            ? `Outro: ${trimmedNotes}`
            : reasonOption.rpcReason;

        if (!finalReason || finalReason.length < 5 || finalReason.length > 500) {
            setErrorMsg('O motivo da recoleta deve conter entre 5 e 500 caracteres.');
            return;
        }

        if (trimmedNotes.length > 500) {
            setErrorMsg('As observações não podem exceder 500 caracteres.');
            return;
        }

        const finalNotes = trimmedNotes ? trimmedNotes : null;

        submittingLockRef.current = true;
        setSubmitting(true);

        try {
            const response = await laboratorioRecoletasService.solicitarRecoleta({
                p_attendance_exam_id: target.attendanceExamId,
                p_expected_collection_version: target.expectedCollectionVersion,
                p_reason: finalReason,
                p_origin_stage: normalizedOriginStage,
                p_notes: finalNotes
            });

            await onSuccess?.(response, target);
        } catch (err) {
            if (isVersionConflictError(err)) {
                setVersionConflictLocked(true);
            }
            setErrorMsg(resolveRecoletaErrorMessage(err));
        } finally {
            submittingLockRef.current = false;
            setSubmitting(false);
        }
    };

    const examDisplay = [target.examCode, target.examName].filter(Boolean).join(' — ') || 'Não informado';
    const collectionDateDisplay = formatCollectionDateDisplay(target.collectionDate);

    const isConfirmDisabled =
        submitting ||
        versionConflictLocked ||
        !selectedReasonCode ||
        (isOutroSelected && trimmedNotes.length < 5);

    const modalContent = (
        <div
            className="unsaved-result-modal-overlay"
            role="dialog"
            aria-modal="true"
            aria-labelledby="modal-solicitar-recoleta-title"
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
                className="unsaved-result-modal"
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
                                backgroundColor: '#fef3c7',
                                color: '#b45309',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexShrink: 0
                            }}
                        >
                            <RotateCcw size={20} />
                        </div>
                        <div>
                            <h2
                                id="modal-solicitar-recoleta-title"
                                style={{
                                    margin: 0,
                                    fontSize: '1.05rem',
                                    fontWeight: 700,
                                    color: '#0f172a'
                                }}
                            >
                                Solicitar recoleta de exame
                            </h2>
                            <p
                                style={{
                                    margin: '0.15rem 0 0 0',
                                    fontSize: '0.82rem',
                                    color: '#64748b'
                                }}
                            >
                                Registre o motivo técnico para abertura de nova coleta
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

                {/* Resumo do Exame / Atendimento */}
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
                            {target.patientName || 'Não informado'}
                        </strong>
                    </div>

                    <div>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Protocolo
                        </span>
                        <strong style={{ color: '#1d4ed8' }}>
                            {target.protocolDisplay || 'Não informado'}
                        </strong>
                    </div>

                    <div>
                        <span style={{ color: '#64748b', fontSize: '0.74rem', fontWeight: 600, display: 'block', textTransform: 'uppercase' }}>
                            Data da coleta
                        </span>
                        <strong style={{ color: '#0f172a' }}>
                            {collectionDateDisplay}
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
                </div>

                {/* Aviso de arquivamento e manutenção do protocolo */}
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
                        <strong>Importante:</strong> Os valores anteriores deste exame serão arquivados no histórico da tentativa atual e o <strong>mesmo número de protocolo</strong> do atendimento será mantido para a recoleta.
                    </div>
                </div>

                {/* Formulário */}
                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                        <label
                            htmlFor="recoleta-reason-select"
                            style={{ fontSize: '0.83rem', fontWeight: 600, color: '#334155' }}
                        >
                            Motivo da recoleta <span style={{ color: '#dc2626' }}>*</span>
                        </label>
                        <select
                            id="recoleta-reason-select"
                            ref={reasonSelectRef}
                            value={selectedReasonCode}
                            onChange={(e) => {
                                setSelectedReasonCode(e.target.value);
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
                                outline: 'none'
                            }}
                        >
                            <option value="">Selecione o motivo...</option>
                            {RECOLETA_REASONS.map((item) => (
                                <option key={item.code} value={item.code}>
                                    {item.label}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <label
                                htmlFor="recoleta-notes-textarea"
                                style={{ fontSize: '0.83rem', fontWeight: 600, color: '#334155' }}
                            >
                                Observações{' '}
                                {isOutroSelected ? (
                                    <span style={{ color: '#dc2626' }}>* (obrigatório para &quot;Outro&quot;)</span>
                                ) : (
                                    <span style={{ color: '#64748b', fontWeight: 400 }}>(opcional)</span>
                                )}
                            </label>
                            <span style={{ fontSize: '0.74rem', color: '#64748b' }}>
                                {notes.length}/{maxNotesLength}
                            </span>
                        </div>
                        <textarea
                            id="recoleta-notes-textarea"
                            rows={3}
                            maxLength={maxNotesLength}
                            placeholder={
                                isOutroSelected
                                    ? 'Descreva detalhadamente o motivo da recoleta (mínimo 5 caracteres)...'
                                    : 'Informações complementares sobre a amostra ou solicitação...'
                            }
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
                                minHeight: '74px',
                                outline: 'none',
                                fontFamily: 'inherit'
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
                                backgroundColor: isConfirmDisabled ? '#cbd5e1' : '#d97706',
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
                            {submitting ? <Loader2 size={15} className="animate-spin spin" /> : <RotateCcw size={15} />}
                            {submitting ? 'Solicitando...' : 'Confirmar solicitação'}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );

    if (typeof document !== 'undefined') {
        return createPortal(modalContent, document.body);
    }

    return modalContent;
};

export default ModalSolicitarRecoleta;
