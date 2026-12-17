import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { 
    FileText, Printer, Search, RefreshCw, Eye,
    Filter, Calendar, Map as MapIcon, CheckCircle2, AlertCircle,
    User, Activity, LayoutDashboard, Loader2, XCircle
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { laboratorioMapasService } from '../../services/api/laboratorioMapas.service';
import { canWriteLaboratorio } from '../../utils/laboratorioAcl';
import {
    formatProtocolDisplay,
    parseOperationalReference,
    compareProtocolNumbers
} from '../../utils/laboratorioHelpers';

import './LaboratorioMapas.css';

// ============================================================================
// Helpers puros de domínio, consolidação virtual e formatação de Mapas
// ============================================================================

export const escapeHtml = (unsafe) => {
    if (unsafe === null || unsafe === undefined || unsafe === '') return '';
    return String(unsafe)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
};

export const formatDate = (dateStr) => {
    if (!dateStr) return '';
    let clean = String(dateStr);
    if (clean.includes('T')) clean = clean.split('T')[0];
    const [y, m, d] = clean.split('-');
    if (!y || !m || !d) return clean;
    return `${d}/${m}/${y}`;
};

export const formatMapOrigin = (rawOrigin) => {
    if (rawOrigin === null || rawOrigin === undefined) return 'NÃO INFORMADO';
    const trimmed = String(rawOrigin).trim();
    if (!trimmed) return 'NÃO INFORMADO';
    if (trimmed === 'UNIDADE_MISTA') return 'UNIDADE MISTA';
    if (trimmed === 'URGENCIA') return 'URGÊNCIA';
    return trimmed.replace(/_/g, ' ');
};

/**
 * Interpreta um campo dedicado de filtro de protocolo (Inicial ou Final),
 * aceitando LAB-YYYY-NNNN, YYYY-NNNN ou sequência numérica pura combinada ao ano da data selecionada.
 * Nunca interpreta o valor como código de paciente.
 */
export const parseProtocolFilterInput = (rawInput, referenceDate) => {
    const ref = parseOperationalReference(rawInput);

    if (ref.kind === 'EMPTY') {
        return { kind: 'EMPTY', valid: true };
    }

    if (ref.kind === 'FULL_PROTOCOL' || ref.kind === 'SHORT_PROTOCOL') {
        if (
            !Number.isSafeInteger(ref.year) ||
            ref.year < 1900 ||
            !Number.isSafeInteger(ref.sequence) ||
            ref.sequence < 0
        ) {
            return {
                kind: 'INVALID',
                valid: false,
                error: 'Protocolo fora dos limites numéricos válidos.'
            };
        }

        return {
            kind: 'PROTOCOL',
            valid: true,
            year: ref.year,
            sequence: ref.sequence,
            canonicalProtocol: ref.canonicalProtocol,
            displayProtocol: formatProtocolDisplay(ref.canonicalProtocol)
        };
    }

    if (ref.kind === 'NUMERIC_AMBIGUOUS') {
        const yearMatch = String(referenceDate || '').trim().match(/^(\d{4})-\d{2}-\d{2}$/);
        if (!yearMatch) {
            return {
                kind: 'INVALID',
                valid: false,
                error: 'Informe uma data válida para utilizar a sequência numérica do protocolo.'
            };
        }

        const yearStr = yearMatch[1];
        const year = Number(yearStr);
        const sequence = Number(ref.digits);

        if (
            !Number.isSafeInteger(year) ||
            year < 1900 ||
            !Number.isSafeInteger(sequence) ||
            sequence < 0
        ) {
            return {
                kind: 'INVALID',
                valid: false,
                error: 'Sequência numérica de protocolo inválida.'
            };
        }

        const paddedSeq = ref.digits.length < 4 ? ref.digits.padStart(4, '0') : ref.digits;
        const canonicalProtocol = `LAB-${yearStr}-${paddedSeq}`;

        return {
            kind: 'PROTOCOL',
            valid: true,
            year,
            sequence,
            canonicalProtocol,
            displayProtocol: formatProtocolDisplay(canonicalProtocol)
        };
    }

    return {
        kind: 'INVALID',
        valid: false,
        error: 'Formato de protocolo inválido. Utilize 2026-5643, LAB-2026-5643 ou apenas a sequência numérica.'
    };
};

/**
 * Valida o par Protocolo Inicial / Protocolo Final (ambos vazios = todos; parcial = erro; invertido = erro).
 */
export const resolveProtocolRangeFilters = (rawStart, rawEnd, referenceDate) => {
    if (!referenceDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(referenceDate).trim())) {
        return { valid: false, error: 'Informe a data.' };
    }

    const startParsed = parseProtocolFilterInput(rawStart, referenceDate);
    const endParsed = parseProtocolFilterInput(rawEnd, referenceDate);

    const hasStart = startParsed.kind !== 'EMPTY';
    const hasEnd = endParsed.kind !== 'EMPTY';

    if ((hasStart && !hasEnd) || (!hasStart && hasEnd)) {
        return {
            valid: false,
            error: 'Preencha os dois protocolos (inicial e final) ou deixe ambos em branco para gerar todos os atendimentos.'
        };
    }

    if (!hasStart && !hasEnd) {
        return {
            valid: true,
            hasRange: false,
            startProtocol: null,
            endProtocol: null,
            startDisplay: null,
            endDisplay: null
        };
    }

    if (!startParsed.valid) {
        return { valid: false, error: startParsed.error };
    }

    if (!endParsed.valid) {
        return { valid: false, error: endParsed.error };
    }

    if (compareProtocolNumbers(startParsed.canonicalProtocol, endParsed.canonicalProtocol) > 0) {
        return {
            valid: false,
            error: 'O protocolo inicial não pode ser maior que o protocolo final.'
        };
    }

    return {
        valid: true,
        hasRange: true,
        startProtocol: startParsed.canonicalProtocol,
        endProtocol: endParsed.canonicalProtocol,
        startDisplay: startParsed.displayProtocol,
        endDisplay: endParsed.displayProtocol
    };
};

/**
 * Identifica se um lote utiliza o modelo versão 2.0 (baseado em protocolo) ou legado versão 1.0.
 */
export const isProtocolBatch = (lote, snapInfo = null) => {
    if (lote?.isVirtual) return true;
    const version = String(snapInfo?.snapshot_version || lote?.snapshot_version || '').trim();
    if (version === '2.0') return true;
    if (version === '1.0') return false;
    return Boolean(
        lote?.start_protocol ||
        lote?.end_protocol ||
        snapInfo?.metadata?.protocol_range
    );
};

/**
 * Formata a identificação de faixa para a lista lateral de lotes e modais.
 */
export const formatBatchRangeLabel = (lote, snapInfo = null) => {
    if (isProtocolBatch(lote, snapInfo)) {
        const rawStart = lote?.start_protocol || snapInfo?.metadata?.protocol_range?.start || null;
        const rawEnd = lote?.end_protocol || snapInfo?.metadata?.protocol_range?.end || null;
        const startFmt = formatProtocolDisplay(rawStart, '');
        const endFmt = formatProtocolDisplay(rawEnd, '');

        if (startFmt && endFmt) {
            return `Prot.: ${startFmt} a ${endFmt}`;
        }
        if (startFmt || endFmt) {
            return `Prot.: ${startFmt || endFmt}`;
        }
        return 'Prot.: Todos';
    }

    const codeStart = snapInfo?.metadata?.code_range?.start ?? lote?.start_patient_code ?? '';
    const codeEnd = snapInfo?.metadata?.code_range?.end ?? lote?.end_patient_code ?? '';
    return `Cód.: ${codeStart} a ${codeEnd}`;
};

export const resolvePatientDisplayName = (pat, customNamesMap = null) => {
    const pId = pat?.patient_id;
    const resolved = pId && customNamesMap ? customNamesMap[pId] : null;
    if (typeof resolved === 'string' && resolved.trim() !== '') {
        return resolved.trim();
    }
    return pat?.name || '';
};

/**
 * Resolve a observação de um bloco sem misturar atendimentos distintos do mesmo paciente.
 * Em snapshots 2.0, preserva estritamente o valor congelado no snapshot (inclusive quando vazio).
 */
export const resolveBlockObservation = (pat, isSnapshotV2, notesByAttendanceId = {}) => {
    if (isSnapshotV2 || pat?._hasSnapshotObservation) {
        return typeof pat?.observations === 'string' ? pat.observations.trim() : '';
    }

    if (typeof pat?.observations === 'string' && pat.observations.trim() !== '') {
        return pat.observations.trim();
    }

    const singleAttendanceId = pat?.attendance_id
        || (Array.isArray(pat?.attendance_ids) && pat.attendance_ids.length === 1 ? pat.attendance_ids[0] : null);

    if (singleAttendanceId && notesByAttendanceId && typeof notesByAttendanceId[singleAttendanceId] === 'string') {
        const byAtt = notesByAttendanceId[singleAttendanceId].trim();
        if (byAtt !== '') return byAtt;
    }

    for (const candidate of [pat?.observation, pat?.obs, pat?.observacao]) {
        if (typeof candidate === 'string' && candidate.trim() !== '') {
            return candidate.trim();
        }
    }

    return '';
};

export const deduplicateExamsForPrint = (exams) => {
    if (!exams || !exams.length) return [];
    const examMap = new Map();
    const normalize = (str) => (str || '').toString().trim().toUpperCase();

    const mergeHistories = (hist1, hist2) => {
        const combined = [...(hist1 || []), ...(hist2 || [])];
        const unique = [];
        const seen = new Set();
        combined.forEach(h => {
            if (!h || (h.value_numeric === null || h.value_numeric === undefined || h.value_numeric === '') && !h.value_text && !h.observation) return;
            const key = `${h.date}_${h.value_numeric ?? h.value_text ?? h.observation}`;
            if (!seen.has(key)) {
                seen.add(key);
                unique.push(h);
            }
        });
        return unique.sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 2).reverse();
    };

    exams.forEach(ex => {
        const exKey = ex.attendance_exam_id || ex.exam_id || `${normalize(ex.code)}::${normalize(ex.name)}`;
        
        if (!examMap.has(exKey)) {
            const cleanEx = { ...ex };
            if (cleanEx.parameters && cleanEx.parameters.length > 0) {
                cleanEx.parameters = cleanEx.parameters.map(p => ({ ...p, history: mergeHistories(p.history, []) }));
            } else {
                cleanEx.history = mergeHistories(cleanEx.history, []);
            }
            examMap.set(exKey, cleanEx);
        } else {
            const existing = examMap.get(exKey);
            const existingParams = existing.parameters || [];
            const newParams = ex.parameters || [];
            
            let base = existing;
            let other = ex;
            
            if (newParams.length > existingParams.length) {
                base = ex;
                other = existing;
            }
            
            const merged = { ...base };
            if (merged.parameters && merged.parameters.length > 0) {
                merged.parameters = merged.parameters.map((p, pIdx) => {
                    const otherP = (other.parameters || [])[pIdx];
                    return { ...p, history: mergeHistories(p.history, otherP?.history) };
                });
            } else {
                merged.history = mergeHistories(merged.history, other.history);
            }
            examMap.set(exKey, merged);
        }
    });

    return Array.from(examMap.values());
};

/**
 * Regra unificada de visibilidade de exames em mapas manuais (compartilhada entre prévia, impressão e bloqueios).
 * No setor HEMATOLOGIA, o exame HEMO (Hemograma Completo) não gera mapa manual de bancada.
 */
export const isHematologiaSectorName = (sectorName) => {
    if (!sectorName) return false;
    return String(sectorName)
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toUpperCase() === 'HEMATOLOGIA';
};

export const isManualMapHiddenExam = (exam, sectorName) => {
    if (!isHematologiaSectorName(sectorName)) return false;
    return String(exam?.code || '').trim().toUpperCase() === 'HEMO';
};

export const filterRenderableExamsForMap = (exams, sectorName) => {
    if (!Array.isArray(exams) || exams.length === 0) return [];
    return exams.filter(exam => !isManualMapHiddenExam(exam, sectorName));
};

export const inspectRenderableMapSnapshot = (lote, rawSnapshot = null) => {
    const raw = rawSnapshot ?? lote?.document_snapshot ?? null;
    const fallbackSector = lote?.sector_name || '';

    if (!raw) {
        return {
            validSnapshot: false,
            snapshot: null,
            sectorName: fallbackSector,
            isHematologia: isHematologiaSectorName(fallbackSector),
            totalBlocks: 0,
            totalSnapshotExams: 0,
            renderableBlocksCount: 0,
            renderableExamsCount: 0,
            hiddenHemoExamsCount: 0,
            isHemoOnlyEmptyMap: false,
            hasRenderableExams: false
        };
    }

    let snap = null;
    try {
        snap = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch {
        snap = null;
    }

    if (!snap || !Array.isArray(snap.patients)) {
        return {
            validSnapshot: false,
            snapshot: null,
            sectorName: fallbackSector,
            isHematologia: isHematologiaSectorName(fallbackSector),
            totalBlocks: 0,
            totalSnapshotExams: 0,
            renderableBlocksCount: 0,
            renderableExamsCount: 0,
            hiddenHemoExamsCount: 0,
            isHemoOnlyEmptyMap: false,
            hasRenderableExams: false
        };
    }

    const sectorName = snap?.metadata?.sector?.name || fallbackSector;
    const isHematologia = isHematologiaSectorName(sectorName);

    let totalSnapshotExams = 0;
    let renderableBlocksCount = 0;
    let renderableExamsCount = 0;
    let hiddenHemoExamsCount = 0;

    for (const pat of snap.patients) {
        const exams = Array.isArray(pat?.exams) ? pat.exams : [];
        totalSnapshotExams += exams.length;

        const visibleExams = filterRenderableExamsForMap(exams, sectorName);
        hiddenHemoExamsCount += (exams.length - visibleExams.length);

        if (visibleExams.length > 0) {
            renderableBlocksCount += 1;
            renderableExamsCount += deduplicateExamsForPrint(visibleExams).length;
        }
    }

    const hasRenderableExams = renderableExamsCount > 0;
    const isHemoOnlyEmptyMap = !hasRenderableExams && hiddenHemoExamsCount > 0;

    return {
        validSnapshot: true,
        snapshot: snap,
        sectorName,
        isHematologia,
        totalBlocks: snap.patients.length,
        totalSnapshotExams,
        renderableBlocksCount,
        renderableExamsCount,
        hiddenHemoExamsCount,
        isHemoOnlyEmptyMap,
        hasRenderableExams
    };
};

export const buildNoResultsToastMessage = ({ isHematologia = false, hasRange = false } = {}) => {
    if (isHematologia) {
        return hasRange
            ? 'Não existem exames manuais elegíveis para Hematologia na data e faixa de protocolos informados. O exame Hemograma Completo (HEMO) não gera mapa manual.'
            : 'Não existem exames manuais elegíveis para Hematologia na data informada. O exame Hemograma Completo (HEMO) não gera mapa manual.';
    }
    return hasRange
        ? 'Nenhum exame foi encontrado para a data, o setor e a faixa de protocolos informados.'
        : 'Nenhum exame foi encontrado para a data e o setor informados.';
};

export const buildEmptyRenderableMapMessage = ({ isHemoOnlyEmptyMap = false, isPending = false } = {}) => {
    const title = isHemoOnlyEmptyMap
        ? 'Mapa manual não aplicável — Lote exclusivo de Hemograma Completo (HEMO)'
        : 'Nenhum exame renderizável neste lote';

    const description = isHemoOnlyEmptyMap
        ? 'Os atendimentos deste lote no setor Hematologia contêm exclusivamente o exame Hemograma Completo (HEMO), que possui fluxo próprio e não gera mapa manual de bancada.'
        : 'Este lote não possui exames elegíveis para renderização e impressão em mapa manual.';

    const guidance = isPending
        ? 'Este lote está com status Pendente. Cancele o lote para liberar o exame/atendimento sem comprometer o histórico.'
        : 'A impressão e a confirmação de impressão estão bloqueadas para evitar a emissão de documentos em branco.';

    const toastMessage = isHemoOnlyEmptyMap
        ? `Este lote contém exclusivamente exames de Hemograma Completo (HEMO), que não geram mapa manual.${isPending ? ' Cancele o lote pendente para liberar o atendimento.' : ''}`
        : `Este lote não possui exames renderizáveis para impressão de mapa manual.${isPending ? ' Cancele o lote pendente para liberar o atendimento.' : ''}`;

    return { title, description, guidance, toastMessage };
};

/**
 * Ordena os blocos para renderização:
 * - Em lotes 2.0 / virtuais: ordenação numérica crescente por protocolo (ano, sequência > 9999) + desempate determinístico.
 * - Em lotes históricos 1.0: preserva estritamente a ordem original do snapshot.
 */
export const prepareBlocksForRender = (snapshot, useProtocolLayout) => {
    const rawBlocks = Array.isArray(snapshot?.patients) ? snapshot.patients : [];
    if (!useProtocolLayout) {
        return rawBlocks;
    }

    return [...rawBlocks].sort((a, b) => {
        const cmp = compareProtocolNumbers(a?.protocol_number, b?.protocol_number);
        if (cmp !== 0) return cmp;
        const timeA = a?.attendance_created_at ? new Date(a.attendance_created_at).getTime() : 0;
        const timeB = b?.attendance_created_at ? new Date(b.attendance_created_at).getTime() : 0;
        if (timeA !== timeB) return timeA - timeB;
        return String(a?.attendance_id || '').localeCompare(String(b?.attendance_id || ''));
    });
};

/**
 * Consolida em memória lotes existentes (v2.0 e/ou v1.0) filtrando estritamente pelos UUIDs exatos
 * retornados em existing_attendance_exam_ids e agrupando por attendance_id (nunca por patient_id ou código).
 */
export const consolidateMapBatchesByProtocol = ({
    allBatchIds,
    dateRef,
    sectorId,
    existingAttendanceExamIds,
    rangeInfo = null,
    lotesData = [],
    customNamesMap = null,
    attendanceContext = null
}) => {
    const allowedExamIds = new Set((existingAttendanceExamIds || []).filter(Boolean));
    if (allowedExamIds.size === 0) {
        return {
            batch: null,
            error: 'A consulta não retornou identificadores de exames elegíveis para consolidar os lotes existentes.'
        };
    }

    const examToAttendanceId = attendanceContext?.examToAttendanceId || {};
    const attendancesById = attendanceContext?.attendancesById || {};

    const consolidatedAttendances = new globalThis.Map();
    const matchedExamIds = new Set();
    const participatingPendingIds = new Set();
    const participatingPrintedIds = new Set();
    let commonSectorName = 'Setor';

    for (const bId of (allBatchIds || [])) {
        const bData = (lotesData || []).find(l => l.id === bId);
        if (!bData || !bData.document_snapshot) {
            return {
                batch: null,
                error: 'Não foi possível carregar o conteúdo completo de um dos lotes existentes para consolidação.'
            };
        }

        const snapInfo = typeof bData.document_snapshot === 'string'
            ? JSON.parse(bData.document_snapshot)
            : bData.document_snapshot;

        if (snapInfo?.metadata?.reference_date && snapInfo.metadata.reference_date !== dateRef) continue;
        if (snapInfo?.metadata?.sector?.id && snapInfo.metadata.sector.id !== sectorId) continue;
        commonSectorName = snapInfo?.metadata?.sector?.name || bData.sector_name || commonSectorName;

        const batchIsV2 = isProtocolBatch(bData, snapInfo);
        const pats = Array.isArray(snapInfo?.patients) ? snapInfo.patients : [];
        let batchContributed = false;

        for (const pat of pats) {
            const exams = Array.isArray(pat?.exams) ? pat.exams : [];
            for (const ex of exams) {
                const aeId = ex?.attendance_exam_id;
                if (!aeId || !allowedExamIds.has(aeId)) {
                    continue;
                }

                const resolvedAttendanceId = ex.attendance_id
                    || (batchIsV2 ? pat.attendance_id : null)
                    || examToAttendanceId[aeId]
                    || null;

                if (!resolvedAttendanceId) {
                    return {
                        batch: null,
                        error: 'Não foi possível associar com segurança um dos exames solicitados ao respectivo atendimento.'
                    };
                }

                const attRecord = attendancesById[resolvedAttendanceId] || null;
                if (pat?.patient_id && attRecord?.patient_id && pat.patient_id !== attRecord.patient_id) {
                    return {
                        batch: null,
                        error: 'Inconsistência detectada entre paciente e atendimento no lote existente. Consolidação interrompida por segurança.'
                    };
                }

                const rawProtocol = ex.protocol_number
                    || (batchIsV2 && pat.attendance_id === resolvedAttendanceId ? pat.protocol_number : null)
                    || attRecord?.protocol_number
                    || null;

                const resolvedProtocol = typeof rawProtocol === 'string' && rawProtocol.trim() !== ''
                    ? rawProtocol.trim()
                    : null;

                if (!resolvedProtocol) {
                    return {
                        batch: null,
                        error: 'Não foi possível determinar com segurança o protocolo de um dos atendimentos nos lotes existentes.'
                    };
                }

                const protoRef = parseOperationalReference(resolvedProtocol);
                if (protoRef.kind !== 'FULL_PROTOCOL' && protoRef.kind !== 'SHORT_PROTOCOL') {
                    return {
                        batch: null,
                        error: 'Um dos atendimentos nos lotes existentes possui formato de protocolo inválido para consolidação.'
                    };
                }

                let resolvedOrigin = 'NÃO INFORMADO';
                let resolvedDoctor = 'NÃO INFORMADO';
                let resolvedObservations = null;
                let resolvedCreatedAt = attRecord?.created_at || pat?.attendance_created_at || null;

                if (batchIsV2 && pat.attendance_id === resolvedAttendanceId) {
                    resolvedOrigin = pat.origin || 'NÃO INFORMADO';
                    resolvedDoctor = pat.doctor || 'NÃO INFORMADO';
                    resolvedObservations = typeof pat.observations === 'string' && pat.observations.trim() !== ''
                        ? pat.observations.trim()
                        : null;
                } else if (attRecord) {
                    resolvedOrigin = formatMapOrigin(attRecord.attendance_origin);
                    resolvedDoctor = typeof attRecord.requesting_doctor === 'string' && attRecord.requesting_doctor.trim() !== ''
                        ? attRecord.requesting_doctor.trim()
                        : 'NÃO INFORMADO';
                    resolvedObservations = typeof attRecord.observations === 'string' && attRecord.observations.trim() !== ''
                        ? attRecord.observations.trim()
                        : null;
                } else {
                    return {
                        batch: null,
                        error: 'Não foi possível isolar com segurança os dados clínicos do atendimento em lote histórico.'
                    };
                }

                batchContributed = true;
                matchedExamIds.add(aeId);

                const resolvedName = resolvePatientDisplayName(pat, customNamesMap);

                if (!consolidatedAttendances.has(resolvedAttendanceId)) {
                    consolidatedAttendances.set(resolvedAttendanceId, {
                        attendance_id: resolvedAttendanceId,
                        attendance_ids: [resolvedAttendanceId],
                        protocol_number: protoRef.canonicalProtocol,
                        attendance_created_at: resolvedCreatedAt,
                        patient_id: pat.patient_id || attRecord?.patient_id || null,
                        code: pat.code ?? null,
                        name: resolvedName,
                        birth_date: pat.birth_date || null,
                        age_at_generation: pat.age_at_generation || 'NÃO INFORMADO',
                        sex: pat.sex || '',
                        origin: resolvedOrigin,
                        doctor: resolvedDoctor,
                        observations: resolvedObservations,
                        _hasSnapshotObservation: true,
                        exams: new globalThis.Map()
                    });
                }

                const consAtt = consolidatedAttendances.get(resolvedAttendanceId);
                if (resolvedName) {
                    consAtt.name = resolvedName;
                }

                const examToStore = {
                    ...ex,
                    attendance_id: resolvedAttendanceId,
                    attendance_exam_id: aeId,
                    protocol_number: protoRef.canonicalProtocol,
                    _batch_generated_at: bData.generated_at
                };

                if (!consAtt.exams.has(aeId)) {
                    consAtt.exams.set(aeId, examToStore);
                } else {
                    const existing = consAtt.exams.get(aeId);
                    const existingParams = (existing.parameters || []).length;
                    const newParams = (ex.parameters || []).length;
                    const existingHist = (existing.parameters || []).reduce((acc, p) => acc + (p.history || []).length, 0);
                    const newHist = (ex.parameters || []).reduce((acc, p) => acc + (p.history || []).length, 0);

                    let shouldReplace = false;
                    if (newParams > existingParams) {
                        shouldReplace = true;
                    } else if (newParams === existingParams) {
                        if (newHist > existingHist) {
                            shouldReplace = true;
                        } else if (newHist === existingHist) {
                            const existingDate = new Date(existing._batch_generated_at || 0).getTime();
                            const newDate = new Date(bData.generated_at || 0).getTime();
                            if (newDate > existingDate) {
                                shouldReplace = true;
                            }
                        }
                    }

                    if (shouldReplace) {
                        consAtt.exams.set(aeId, examToStore);
                    }
                }
            }
        }

        if (batchContributed) {
            if (bData.status === 'PENDING') participatingPendingIds.add(bId);
            else if (bData.status === 'PRINTED') participatingPrintedIds.add(bId);
        }
    }

    if (matchedExamIds.size !== allowedExamIds.size) {
        return {
            batch: null,
            error: 'Não foi possível localizar com segurança todos os exames solicitados nos snapshots dos lotes existentes.'
        };
    }

    const finalAttendances = [];
    for (const consAtt of consolidatedAttendances.values()) {
        const examsArray = Array.from(consAtt.exams.values()).sort((a, b) => {
            const codeCmp = String(a.code || '').localeCompare(String(b.code || ''));
            if (codeCmp !== 0) return codeCmp;
            return String(a.attendance_exam_id || '').localeCompare(String(b.attendance_exam_id || ''));
        });
        if (examsArray.length > 0) {
            finalAttendances.push({ ...consAtt, exams: examsArray });
        }
    }

    if (finalAttendances.length === 0) {
        return {
            batch: null,
            error: 'Nenhum exame elegível pôde ser consolidado para impressão.'
        };
    }

    const sortedAttendances = prepareBlocksForRender({ patients: finalAttendances }, true);
    const actualStartProto = sortedAttendances[0]?.protocol_number || null;
    const actualEndProto = sortedAttendances[sortedAttendances.length - 1]?.protocol_number || null;
    const effectiveStartProto = rangeInfo?.startProtocol || actualStartProto;
    const effectiveEndProto = rangeInfo?.endProtocol || actualEndProto;

    return {
        error: null,
        batch: {
            id: 'VIRTUAL',
            isVirtual: true,
            snapshot_version: '2.0',
            start_protocol: effectiveStartProto,
            end_protocol: effectiveEndProto,
            status: participatingPendingIds.size === 0 ? 'PRINTED' : 'PENDING',
            participatingPendingIds: Array.from(participatingPendingIds),
            participatingPrintedIds: Array.from(participatingPrintedIds),
            document_snapshot: {
                snapshot_version: '2.0',
                metadata: {
                    reference_date: dateRef,
                    sector: { id: sectorId, name: commonSectorName },
                    batch_id: 'CONSOLIDADO',
                    protocol_range: {
                        start: effectiveStartProto,
                        end: effectiveEndProto,
                        actual_start: actualStartProto,
                        actual_end: actualEndProto,
                        requested_start: rangeInfo?.startProtocol || null,
                        requested_end: rangeInfo?.endProtocol || null,
                        mode: rangeInfo?.hasRange ? 'RANGE' : 'ALL'
                    }
                },
                patients: sortedAttendances
            }
        }
    };
};

/**
 * Constrói o documento HTML completo para impressão/reimpressão A4,
 * suportando layout padrão e layout compacto de Urinálise, tanto em v2.0 (protocolo) quanto em v1.0 (legado).
 */
export const buildMapaPrintHtml = ({
    lote,
    snapshot,
    displayName,
    dataHoraImpressao,
    originUrl = '',
    customNamesMap = null,
    notesByAttendanceId = {}
}) => {
    const inspection = inspectRenderableMapSnapshot(lote, snapshot);
    if (!inspection.validSnapshot || !inspection.hasRenderableExams) {
        return null;
    }

    const useProtocolLayout = isProtocolBatch(lote, snapshot);
    const isArchive = lote?.isArchive === true && snapshot.metadata?.archive_only === true;
    const archiveGeneratedAt = isArchive
        ? new Date(snapshot.metadata.generated_at).toLocaleString('pt-BR')
        : '';

    const cssStyles = `
        @page { size: A4 portrait; margin: 10mm 12mm 12mm 12mm; }
        html, body { width: 100%; margin: 0; padding: 0; }
        * { box-sizing: border-box; }
        .mapa-print-document {
            width: 100%;
            max-width: none;
            margin: 0;
            padding: 0;
            box-sizing: border-box;
            font-family: Arial, Helvetica, sans-serif;
            color: #333;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
        }

        .mapa-print-header-top {
            display: grid;
            grid-template-columns: minmax(0, 1fr) auto;
            align-items: center;
            gap: 16px;
        }
        .mapa-print-laboratorio-container {
            display: flex;
            flex-direction: column;
            justify-content: center;
            gap: 2px;
        }
        .mapa-print-laboratorio-l1 {
            font-size: 15px;
            line-height: 1.1;
            font-weight: 700;
            color: #0f172a;
            margin: 0;
            text-transform: uppercase;
        }
        .mapa-print-laboratorio-l2 {
            font-size: 12px;
            line-height: 1.2;
            font-weight: 500;
            color: #475569;
            margin: 0;
        }
        .mapa-print-logos {
            display: flex;
            align-items: center;
            justify-content: flex-end;
            gap: 10px;
            flex-shrink: 0;
        }
        .mapa-print-logo-prefeitura {
            width: auto;
            max-width: 105px;
            max-height: 40px;
            object-fit: contain;
        }
        .mapa-print-logo-laboratorio {
            width: auto;
            max-width: 36px;
            max-height: 36px;
            object-fit: contain;
        }
        .mapa-print-title-area {
            text-align: center;
            margin-top: 10px;
            padding-bottom: 8px;
            margin-bottom: 12px;
            border-bottom: 1px solid #e2e8f0;
        }
        .mapa-print-title-area h1 {
            margin: 0;
            font-size: 18px;
            line-height: 1.15;
            font-weight: 700;
            letter-spacing: 0.01em;
            color: #0f172a;
        }
        .mapa-print-reference {
            display: inline-block;
            margin-top: 6px;
            padding: 4px 12px;
            font-size: 10px;
            line-height: 1.2;
            font-weight: 600;
            color: #1e293b;
            background-color: #f8fafc;
            border: 1px solid #e2e8f0;
            border-radius: 6px;
        }

        .patient-block {
            margin-top: 14px;
            break-inside: avoid;
            page-break-inside: avoid;
        }
        .patient-header {
            padding: 7px 9px;
            font-size: 11px;
            line-height: 1.3;
            border: 1px solid #cbd5e1;
            border-left: 3px solid #64748b;
            font-weight: bold;
            display: flex;
            flex-direction: column;
            align-items: flex-start;
            gap: 4px;
            background: #f8fafc;
        }
        .patient-id-line {
            display: flex;
            flex-wrap: wrap;
            align-items: baseline;
            justify-content: space-between;
            gap: 4px 12px;
            width: 100%;
            color: #1e293b;
            word-break: break-word;
        }
        .patient-primary-group {
            min-width: 0;
            word-break: break-word;
        }
        .protocol-highlight {
            font-weight: 800;
            font-size: 11.5px;
            color: #0f172a;
            letter-spacing: 0.01em;
        }
        .patient-code-secondary {
            font-size: 9.5px;
            font-weight: 500;
            color: #64748b;
            white-space: nowrap;
        }
        .patient-obs {
            font-size: 10.5px;
            line-height: 1.3;
            color: #334155;
            font-weight: 400;
            width: 100%;
            word-break: break-word;
            overflow-wrap: anywhere;
            white-space: normal;
        }
        .patient-obs strong {
            font-weight: 700;
            color: #1e293b;
        }
        
        .lab-patient-exams { width: 100%; border-collapse: collapse; font-size: 11px; table-layout: fixed; }
        .lab-patient-exams th { text-align: left; padding: 6px 9px; border-bottom: 1px solid #e2e8f0; font-size: 10px; }
        .lab-patient-exams td { padding: 0 4px; border-bottom: 1px dotted #e2e8f0; vertical-align: top; }
        
        .col-ex-main { vertical-align: top; }
        .col-ex-hist1 { width: 35mm; color: #64748b; font-size: 9px; padding-left: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding-top: 8px; }
        .col-ex-hist2 { width: 35mm; color: #64748b; font-size: 9px; padding-left: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding-top: 8px; }
        
        .exam-row {
            display: grid;
            grid-template-columns: 62px minmax(0, 1fr);
            column-gap: 12px;
            padding: 8px 4px;
            break-inside: avoid;
            page-break-inside: avoid;
        }
        .exam-code {
            font-size: 10px;
            font-weight: 800;
            white-space: nowrap;
        }
        .exam-name {
            font-size: 11px;
            line-height: 1.25;
            font-weight: 600;
            margin-bottom: 4px;
        }
        .parameter-row {
            display: grid;
            grid-template-columns: minmax(140px, auto) minmax(100px, 1fr);
            align-items: end;
            column-gap: 8px;
            min-height: 17px;
            font-size: 10px;
        }
        .parameter-line {
            width: 100%;
            min-width: 100px;
            border-bottom: 1px solid #b8c5d3;
        }
        
        .hist-row-container { display: flex; justify-content: flex-start; align-items: baseline; gap: 12px; margin-bottom: 4px; min-height: 14px; }
        .hist-item { display: inline-block; white-space: nowrap; }
        
        .lab-paper-footer { margin-top: 30px; border-top: 1px solid #e2e8f0; padding-top: 5px; font-size: 9px; color: #94a3b8; display: flex; justify-content: space-between; }
        
        .lab-urinalise-compact { margin-bottom: 8px; padding: 6px 8px; border: 1px solid #cbd5e1; border-radius: 6px; break-inside: avoid; page-break-inside: avoid; background: transparent; }
        .lab-urinalise-header { display: flex; flex-direction: column; gap: 4px; background-color: #f8fafc; border-bottom: 1px solid #e2e8f0; padding: 6px 8px; margin: -6px -8px 6px -8px; border-radius: 5px 5px 0 0; box-sizing: border-box; }
        .u-header-main { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 16px; align-items: baseline; }
        .u-patient-identification { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
        .u-patient-demographics { display: flex; align-items: center; justify-content: flex-end; gap: 14px; flex-shrink: 0; white-space: nowrap; }
        .u-code { font-weight: 600; font-size: 8.5px; color: #475569; white-space: nowrap; }
        .u-protocol { font-weight: 800; font-size: 9.5px; color: #0f172a; white-space: nowrap; letter-spacing: 0.01em; }
        .u-patient-code-sec { font-size: 8px; font-weight: 500; color: #64748b; white-space: nowrap; }
        .u-name { font-weight: 700; font-size: 9.5px; color: #111827; white-space: normal; overflow-wrap: anywhere; }
        .u-age, .u-sex { font-weight: 600; font-size: 9.5px; color: #111827; }
        .u-header-sub { font-size: 8.5px; line-height: 1.25; color: #475569; display: flex; flex-wrap: wrap; gap: 8px; font-weight: 400; align-items: baseline; }
        .u-header-obs { font-size: 8.5px; line-height: 1.25; color: #334155; font-weight: 400; width: 100%; word-break: break-word; overflow-wrap: anywhere; white-space: normal; }
        .u-header-obs strong { font-weight: 700; color: #111827; }
        .u-sep { color: #cbd5e1; }
        .u-exam-title { font-weight: 700; font-size: 10.5px; text-align: center; margin-bottom: 6px; color: #111827; }
        .u-exam-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); column-gap: 12px; row-gap: 4px; }
        .u-param-item { display: flex; align-items: flex-end; font-size: 9px; color: #000; line-height: 1.1; }
        .u-param-obs { grid-column: 1 / -1; margin-top: 2px; }
        .u-param-label { margin-right: 4px; white-space: nowrap; }
        .u-param-line { flex: 1; border-bottom: 1px solid #94a3b8; min-width: 20px; position: relative; top: -3px; }
    `;

    const renderHistItemHTML = (histArray, index) => {
        if (!histArray || histArray.length <= index) return '';
        const h = histArray[index];
        if (!h) return '';
        const rawVal = h.value_numeric !== null && h.value_numeric !== undefined && h.value_numeric !== ''
            ? h.value_numeric
            : (h.value_text || h.observation || '');
        const val = String(rawVal).trim();
        if (!val) return '';
        let displayVal = val;
        const numericMatch = displayVal.match(/^([<>]?\s*[\d.,]+)\s+[a-zA-Z/%µ].*$/);
        if (numericMatch && numericMatch[1]) {
            displayVal = numericMatch[1];
        }
        return `<span class="hist-item">${formatDate(h.date)} &rarr; ${escapeHtml(displayVal)}</span>`;
    };

    const sectorName = snapshot.metadata?.sector?.name || 'SETOR DESCONHECIDO';
    const isUrinalise = sectorName.trim().toUpperCase() === 'URINÁLISE' || sectorName.trim().toUpperCase() === 'URINALISE';

    let bodyHtml = '';
    const blocksToRender = prepareBlocksForRender(snapshot, useProtocolLayout);

    blocksToRender.forEach(pat => {
        const examesVisiveis = filterRenderableExamsForMap(pat.exams, sectorName);

        if (examesVisiveis.length === 0) return;

        const deduplicatedExams = deduplicateExamsForPrint(examesVisiveis);
        const resolvedObs = resolveBlockObservation(pat, useProtocolLayout, notesByAttendanceId);
        const resolvedName = resolvePatientDisplayName(pat, customNamesMap);
        const protocolDisplay = formatProtocolDisplay(pat.protocol_number, 'Não informado');
        const secondaryCode = pat?.code !== null && pat?.code !== undefined && String(pat.code).trim() !== ''
            ? String(pat.code).trim()
            : null;

        if (isUrinalise) {
            let examsHtml = '';
            deduplicatedExams.forEach(ex => {
                let gridHtml = '';
                if (ex.parameters && ex.parameters.length > 0) {
                    const col1Keys = ['VOLUME', 'DENSIDADE', 'CORPO', 'CETONICO', 'CETÔNICO', 'BILIRRUBINA', 'EPITELIAIS', 'HEMÁCIAS', 'HEMACIAS', 'CRISTAIS'];
                    const col2Keys = ['COR', 'PH', 'GLICOSE', 'SANGUE', 'HEMOGLOBINA', 'FILAMENTO', 'BACTÉRIA', 'BACTERIA', 'LEVEDUR'];
                    const getCol = (name) => {
                        const n = String(name || '').toUpperCase();
                        if (n.includes('OBSERVA')) return 4;
                        if (col1Keys.some(k => n.includes(k))) return 1;
                        if (col2Keys.some(k => n.includes(k))) return 2;
                        return 3;
                    };
                    const col1 = [], col2 = [], col3 = [], obs = [];
                    ex.parameters.forEach(p => {
                        const c = getCol(p.name);
                        if (c === 1) col1.push(p);
                        else if (c === 2) col2.push(p);
                        else if (c === 4) obs.push(p);
                        else col3.push(p);
                    });
                    const maxRows = Math.max(col1.length, col2.length, col3.length);
                    const sortedParams = [];
                    for (let i = 0; i < maxRows; i++) {
                        if (col1[i]) sortedParams.push({ ...col1[i] }); else sortedParams.push({ name: '', _empty: true });
                        if (col2[i]) sortedParams.push({ ...col2[i] }); else sortedParams.push({ name: '', _empty: true });
                        if (col3[i]) sortedParams.push({ ...col3[i] }); else sortedParams.push({ name: '', _empty: true });
                    }
                    sortedParams.push(...obs);

                    sortedParams.forEach((p) => {
                        if (p._empty) {
                            gridHtml += `<div style="visibility: hidden"></div>`;
                            return;
                        }
                        const isObs = String(p.name || '').toUpperCase().includes('OBSERVA');
                        gridHtml += `
                            <div class="u-param-item ${isObs ? 'u-param-obs' : ''}">
                                <span class="u-param-label">${escapeHtml(p.name)}:</span>
                                <div class="u-param-line"></div>
                            </div>
                        `;
                    });
                } else {
                    gridHtml += `
                        <div class="u-param-item u-param-obs">
                            <span class="u-param-label">Resultado:</span>
                            <div class="u-param-line"></div>
                        </div>
                    `;
                }

                examsHtml += `
                    <div class="lab-urinalise-exam">
                        <div class="u-exam-title">${escapeHtml(ex.name).toUpperCase()}</div>
                        <div class="u-exam-grid">
                            ${gridHtml}
                        </div>
                    </div>
                `;
            });

            if (useProtocolLayout) {
                bodyHtml += `
                    <div class="lab-urinalise-compact">
                        <div class="lab-urinalise-header">
                            <div class="u-header-main">
                                <div class="u-patient-identification">
                                    <span class="u-protocol">PROT. ${escapeHtml(protocolDisplay)}</span>
                                    <span class="u-name">${escapeHtml(resolvedName)}</span>
                                </div>
                                <div class="u-patient-demographics">
                                    <span class="u-age">${escapeHtml(pat.age_at_generation)}</span>
                                    <span class="u-sex">${escapeHtml(pat.sex)}</span>
                                </div>
                            </div>
                            <div class="u-header-sub">
                                ${secondaryCode ? `<span class="u-patient-code-sec">Cód. Pac.: ${escapeHtml(secondaryCode)}</span><span class="u-sep">|</span>` : ''}
                                <span>Origem: ${escapeHtml(pat.origin)}</span>
                                <span class="u-sep">|</span>
                                <span>Médico: ${escapeHtml(pat.doctor || 'NÃO INFORMADO')}</span>
                            </div>
                            ${resolvedObs ? `
                            <div class="u-header-obs">
                                <strong>Observação:</strong> ${escapeHtml(resolvedObs)}
                            </div>
                            ` : ''}
                        </div>
                        ${examsHtml}
                    </div>
                `;
            } else {
                bodyHtml += `
                    <div class="lab-urinalise-compact">
                        <div class="lab-urinalise-header">
                            <div class="u-header-main">
                                <div class="u-patient-identification">
                                    <span class="u-code">CÓD. ${escapeHtml(pat.code)}</span>
                                    <span class="u-name">${escapeHtml(resolvedName)}</span>
                                </div>
                                <div class="u-patient-demographics">
                                    <span class="u-age">${escapeHtml(pat.age_at_generation)}</span>
                                    <span class="u-sex">${escapeHtml(pat.sex)}</span>
                                </div>
                            </div>
                            <div class="u-header-sub">
                                <span>Origem: ${escapeHtml(pat.origin)}</span>
                                <span class="u-sep">|</span>
                                <span>Médico: ${escapeHtml(pat.doctor || 'NÃO INFORMADO')}</span>
                            </div>
                            ${resolvedObs ? `
                            <div class="u-header-obs">
                                <strong>Observação:</strong> ${escapeHtml(resolvedObs)}
                            </div>
                            ` : ''}
                        </div>
                        ${examsHtml}
                    </div>
                `;
            }
        } else {
            let examsRows = '';
            deduplicatedExams.forEach(ex => {
                let paramsHtml = '';
                let hist1Html = '';
                let hist2Html = '';

                if (ex.parameters && ex.parameters.length > 0) {
                    ex.parameters.forEach(p => {
                        paramsHtml += `
                            <div class="parameter-row">
                                <span>${escapeHtml(p.name || ':')}</span>
                                <div class="parameter-line"></div>
                            </div>
                        `;
                        hist1Html += `<div class="hist-row-container">${renderHistItemHTML(p.history, 0)}</div>`;
                        hist2Html += `<div class="hist-row-container">${renderHistItemHTML(p.history, 1)}</div>`;
                    });
                } else {
                    paramsHtml = `
                        <div class="parameter-row">
                            <span>:</span>
                            <div class="parameter-line"></div>
                        </div>
                    `;
                    hist1Html = `<div class="hist-row-container">${renderHistItemHTML(ex.history, 0)}</div>`;
                    hist2Html = `<div class="hist-row-container">${renderHistItemHTML(ex.history, 1)}</div>`;
                }

                examsRows += `
                    <tr>
                        <td class="col-ex-main">
                            <div class="exam-row">
                                <div class="exam-code">${escapeHtml(ex.code)}</div>
                                <div>
                                    <div class="exam-name">${escapeHtml(ex.name)}</div>
                                    <div>${paramsHtml}</div>
                                </div>
                            </div>
                        </td>
                        <td class="col-ex-hist1">${hist1Html}</td>
                        <td class="col-ex-hist2">${hist2Html}</td>
                    </tr>
                `;
            });

            const identificationHeaderHtml = useProtocolLayout
                ? `
                    <div class="patient-id-line">
                        <div class="patient-primary-group">
                            <span class="protocol-highlight">PROT. ${escapeHtml(protocolDisplay)}</span> — <span>${escapeHtml(resolvedName)}</span>
                        </div>
                        ${secondaryCode ? `<span class="patient-code-secondary">Cód. Pac.: ${escapeHtml(secondaryCode)}</span>` : ''}
                    </div>
                `
                : `
                    <div style="word-break: break-word; color: #1e293b; width: 100%;">
                        <span style="font-weight: 800;">CÓD. ${escapeHtml(pat.code)}</span> — <span>${escapeHtml(resolvedName)}</span>
                    </div>
                `;

            bodyHtml += `
                <div class="patient-block">
                    <div class="patient-header">
                        ${identificationHeaderHtml}
                        <div style="display: flex; flex-wrap: wrap; gap: 6px; align-items: center; color: #475569; width: 100%;">
                            <span>${escapeHtml(pat.age_at_generation)}</span>
                            <span style="color: #94a3b8;">|</span>
                            <span>${escapeHtml(pat.sex)}</span>
                            <span style="color: #94a3b8;">|</span>
                            <span>Origem: ${escapeHtml(pat.origin)}</span>
                            <span style="color: #94a3b8;">|</span>
                            <span>Médico: ${escapeHtml(pat.doctor || 'NÃO INFORMADO')}</span>
                        </div>
                        ${resolvedObs ? `
                        <div class="patient-obs">
                            <strong>Observação:</strong> ${escapeHtml(resolvedObs)}
                        </div>
                        ` : ''}
                    </div>
                    <table class="lab-patient-exams">
                        ${examsRows}
                    </table>
                </div>
            `;
        }
    });

    const logoPrefSrc = originUrl ? new URL('/logo-prefeitura-pb.jpg', originUrl).href : '/logo-prefeitura-pb.jpg';
    const logoLabSrc = originUrl ? new URL('/logo-laboratorio-pb.jpg', originUrl).href : '/logo-laboratorio-pb.jpg';

    return `
        <!DOCTYPE html>
        <html lang="pt-BR">
        <head>
            <meta charset="UTF-8">
            <title>${isArchive ? 'Mapa para Arquivo' : 'Mapa Coletivo'} - ${escapeHtml(sectorName)}</title>
            <style>${cssStyles}</style>
        </head>
        <body>
          <div class="mapa-print-document">
            <header class="mapa-print-header">
                <div class="mapa-print-header-top">
                    <div class="mapa-print-laboratorio-container">
                        <div class="mapa-print-laboratorio-l1">LABORATÓRIO MUNICIPAL</div>
                        <div class="mapa-print-laboratorio-l2">Lindoberg Cândido de Souza</div>
                    </div>
                    <div class="mapa-print-logos">
                        <img src="${logoPrefSrc}" alt="Prefeitura" class="mapa-print-logo-prefeitura">
                        <img src="${logoLabSrc}" alt="Laboratório" class="mapa-print-logo-laboratorio">
                    </div>
                </div>
                <div class="mapa-print-title-area">
                    <h1>${isArchive ? 'MAPA DE TRABALHO — ARQUIVO' : 'MAPA DE TRABALHO COLETIVO'}</h1>
                    ${isArchive ? `<div style="font-size:10px;font-weight:bold;margin-top:5px;color:#334155">EMISSÃO RETROATIVA — EXAMES JÁ LIBERADOS</div>
                    <div style="font-size:9px;margin-top:4px;color:#475569">Reconstituído em ${escapeHtml(archiveGeneratedAt)} a partir do cadastro atual. Campos de trabalho em branco; não substitui o laudo.</div>` : ''}
                    <div class="mapa-print-reference">SETOR: ${escapeHtml(sectorName).toUpperCase()} | DATA REF: ${formatDate(snapshot.metadata?.reference_date)}</div>
                </div>
            </header>
            ${bodyHtml}
            <div class="lab-paper-footer">
                <p>${isArchive ? 'Emitido para arquivo por' : 'Impresso por'}: ${escapeHtml(displayName)} em ${escapeHtml(dataHoraImpressao)}</p>
                <p>${isArchive ? 'Gestão 360 - Sem lote operacional' : `Gestão 360 - Lote: ${escapeHtml(snapshot.metadata?.batch_id)}`}</p>
            </div>
          </div>
        </body>
        </html>
    `;
};

// ============================================================================
// Componente Principal
// ============================================================================

const LaboratorioMapas = () => {
    const todayDate = new Date().toISOString().split('T')[0];

    const { authUser, tenantLink } = useAuth();
    const currentTenantId = tenantLink?.tenant_id || tenantLink?.id;
    
    const displayName = authUser?.user_metadata?.full_name
        || authUser?.user_metadata?.name
        || (authUser?.email ? authUser.email.split('@')[0].replace('.', ' ').replace(/\b\w/g, c => c.toUpperCase()) : 'Usuário não identificado');

    const [sectoresOptions, setSectoresOptions] = useState([]);
    
    const [filters, setFilters] = useState({ 
        data: todayDate, 
        setor: '', 
        protocoloInicial: '', 
        protocoloFinal: '' 
    });

    const [listFilterState, setListFilterState] = useState('TODOS');
    // A prévia de arquivo fica somente na sessão, fora da fila e dos lotes operacionais.
    const [archiveMode, setArchiveMode] = useState(false);
    const [archivePreview, setArchivePreview] = useState(null);
    const archiveRequestRef = useRef(0);

    useEffect(() => {
        archiveRequestRef.current += 1;
        setArchiveMode(false);
        setArchivePreview(null);
    }, [currentTenantId]);

    // Alterar os filtros invalida a prévia retroativa, inclusive requisições em andamento.
    useEffect(() => {
        archiveRequestRef.current += 1;
        setArchivePreview(null);
    }, [filters.data, filters.setor, filters.protocoloInicial, filters.protocoloFinal]);

    const [sectorSearchText, setSectorSearchText] = useState('');
    const [showSectorOptions, setShowSectorOptions] = useState(false);
    const [highlightedIndex, setHighlightedIndex] = useState(-1);
    const [sectorOptionsPosition, setSectorOptionsPosition] = useState({ top: 0, left: 0, width: 0 });

    const [lotes, setLotes] = useState([]);
    const [selectedLoteId, setSelectedLoteId] = useState(null);
    const [pendingAutoPrintBatchId, setPendingAutoPrintBatchId] = useState(null);
    const [attendanceNotesById, setAttendanceNotesById] = useState({});
    const [patientNamesById, setPatientNamesById] = useState({});
    
    const [loadingList, setLoadingList] = useState(false);
    const [loadingGen, setLoadingGen] = useState(false);
    const [loadingAction, setLoadingAction] = useState(false);
    const [loadingPreview, setLoadingPreview] = useState(false);

    const [estatisticas, setEstatisticas] = useState({ pendentes: 0, impressos: 0, pacientes: 0, exames: 0 });

    const [toast, setToast] = useState({ visible: false, message: '', type: 'success' });
    const [confirmModal, setConfirmModal] = useState({ visible: false, type: '', loteId: null, message: '', batchIds: [] });

    const previewRef = useRef(null);
    const dataRef = useRef(null);
    const protocoloInicialRef = useRef(null);
    const protocoloFinalRef = useRef(null);
    const gerarBtnRef = useRef(null);
    const setorInputRef = useRef(null);

    const showToast = (message, type = 'success') => {
        setToast({ visible: true, message, type });
        setTimeout(() => setToast({ visible: false, message: '', type: 'success' }), 5000);
    };

    useEffect(() => {
        const fetchSectores = async () => {
            if (!currentTenantId) return;
            try {
                const { data } = await supabase.from('lab_exam_sectors').select('id, name, code').eq('tenant_id', currentTenantId).order('name');
                if (data) setSectoresOptions(data);
            } catch (err) {
                console.error('Erro ao buscar setores', err);
            }
        };
        fetchSectores();
        carregarLotes();
        laboratorioMapasService.carregarEstatisticas(currentTenantId).then(setEstatisticas);
    }, [currentTenantId]);

    const updateSectorOptionsPosition = () => {
        if (setorInputRef.current) {
            const rect = setorInputRef.current.getBoundingClientRect();
            setSectorOptionsPosition({
                top: rect.bottom,
                left: rect.left,
                width: rect.width
            });
        }
    };

    useEffect(() => {
        if (showSectorOptions) {
            updateSectorOptionsPosition();
            window.addEventListener('scroll', updateSectorOptionsPosition, true);
            window.addEventListener('resize', updateSectorOptionsPosition);
            return () => {
                window.removeEventListener('scroll', updateSectorOptionsPosition, true);
                window.removeEventListener('resize', updateSectorOptionsPosition);
            };
        }
    }, [showSectorOptions]);

    // Hidrata metadados auxiliares em memória (nomes atuais e, apenas para snapshots 1.0, observações por attendance_id)
    const hydrateAuxiliaryBatchData = async (loteObj, rawSnapshot) => {
        if (!currentTenantId || !rawSnapshot) return;
        try {
            const snap = typeof rawSnapshot === 'string' ? JSON.parse(rawSnapshot) : rawSnapshot;
            if (!snap || !Array.isArray(snap.patients) || snap.patients.length === 0) return;

            const patientIds = [...new Set(snap.patients.map(p => p?.patient_id).filter(Boolean))];
            const isV2 = isProtocolBatch(loteObj, snap);

            const legacyAttendanceIds = [];
            if (!isV2) {
                for (const pat of snap.patients) {
                    if (pat?.attendance_id) {
                        legacyAttendanceIds.push(pat.attendance_id);
                    } else if (Array.isArray(pat?.attendance_ids) && pat.attendance_ids.length === 1 && pat.attendance_ids[0]) {
                        legacyAttendanceIds.push(pat.attendance_ids[0]);
                    }
                }
            }

            const [notesByAtt, namesById] = await Promise.all([
                legacyAttendanceIds.length > 0
                    ? laboratorioMapasService.buscarObservacoesPorAtendimentos(currentTenantId, legacyAttendanceIds)
                    : Promise.resolve({}),
                patientIds.length > 0
                    ? laboratorioMapasService.buscarNomesPacientesPorIds(currentTenantId, patientIds)
                    : Promise.resolve({})
            ]);

            if (notesByAtt && Object.keys(notesByAtt).length > 0) {
                setAttendanceNotesById(prev => ({ ...prev, ...notesByAtt }));
            }
            if (namesById && Object.keys(namesById).length > 0) {
                setPatientNamesById(prev => ({ ...prev, ...namesById }));
            }
        } catch (error) {
            console.error('[Mapas] Erro ao carregar metadados auxiliares do lote:', error);
        }
    };

    useEffect(() => {
        if (!selectedLoteId || !currentTenantId) return;
        const lote = lotes.find(l => l.id === selectedLoteId);
        if (!lote || !lote.document_snapshot) return;
        hydrateAuxiliaryBatchData(lote, lote.document_snapshot);
    }, [selectedLoteId, lotes, currentTenantId]);

    const normalizeString = (str) => {
        if (!str) return '';
        return str.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, "").toLowerCase();
    };

    const filteredSectors = sectoresOptions.filter(sec => {
        const search = normalizeString(sectorSearchText);
        const name = normalizeString(sec.name);
        const code = normalizeString(sec.code);
        return name.includes(search) || code.includes(search);
    });

    const handleSelectSector = (sec) => {
        setFilters({ ...filters, setor: sec.id });
        setSectorSearchText(sec.code ? `${sec.code} - ${sec.name}` : sec.name);
        setShowSectorOptions(false);
        requestAnimationFrame(() => {
            if (protocoloInicialRef.current) protocoloInicialRef.current.focus();
        });
    };

    const carregarLotes = async (preservedId = null) => {
        if (!currentTenantId) return;
        setLoadingList(true);
        try {
            const data = await laboratorioMapasService.listarLotes(currentTenantId);
            setLotes(listaAtual => {
                const snapById = new globalThis.Map(
                    (listaAtual || []).filter(l => l.document_snapshot).map(l => [l.id, l.document_snapshot])
                );
                return (data || []).map(l => snapById.has(l.id) ? { ...l, document_snapshot: snapById.get(l.id) } : l);
            });
            
            const idToSelect = preservedId || selectedLoteId;
            if (idToSelect && data) {
                if (!data.find(l => l.id === idToSelect)) {
                    if (!preservedId) setSelectedLoteId(null);
                } else if (preservedId) {
                    setSelectedLoteId(preservedId);
                }
            }
        } catch (error) {
            showToast('Erro ao listar lotes históricos.', 'error');
        } finally {
            setLoadingList(false);
        }
    };

    const handleSelectLote = async (id) => {
        archiveRequestRef.current += 1;
        setArchivePreview(null);
        setSelectedLoteId(id);
        if (!id || !currentTenantId) return;
        
        const loteExistente = lotes.find(l => l.id === id);
        if (!loteExistente || !loteExistente.document_snapshot) {
            setLoadingPreview(true);
            try {
                const detalhes = await laboratorioMapasService.buscarDetalhesLote(currentTenantId, id);
                if (detalhes && detalhes.document_snapshot) {
                    const mergedLote = { ...(loteExistente || {}), ...detalhes };
                    await hydrateAuxiliaryBatchData(mergedLote, detalhes.document_snapshot);
                    setLotes(listaAtual => listaAtual.map(l => l.id === id ? { ...l, ...detalhes } : l));
                }
            } catch (err) {
                console.error('Erro ao buscar detalhes do lote', err);
            } finally {
                setLoadingPreview(false);
            }
        }
    };

    const handleGerarLote = async () => {
        if (!currentTenantId || loadingGen || !canWriteLaboratorio(tenantLink?.role)) return;

        if (!filters.data) return showToast('Informe a data.', 'warning');
        if (!filters.setor) return showToast('Selecione um setor.', 'warning');
        
        const rangeValidation = resolveProtocolRangeFilters(
            filters.protocoloInicial,
            filters.protocoloFinal,
            filters.data
        );

        if (!rangeValidation.valid) {
            return showToast(rangeValidation.error, 'warning');
        }

        if (archiveMode && !rangeValidation.hasRange) {
            return showToast('Informe os protocolos inicial e final para o mapa de arquivo.', 'warning');
        }

        setArchivePreview(null);
        setLoadingGen(true);
        try {
            if (archiveMode) {
                const requestToken = ++archiveRequestRef.current;
                setSelectedLoteId(null);
                setPendingAutoPrintBatchId(null);

                const archiveResponse = await laboratorioMapasService.gerarMapaParaArquivo({
                    tenantId: currentTenantId,
                    referenceDate: filters.data,
                    sectorId: filters.setor,
                    startProtocol: rangeValidation.startProtocol,
                    endProtocol: rangeValidation.endProtocol
                });
                if (requestToken !== archiveRequestRef.current) return;
                if (archiveResponse?.state === 'NO_RESULTS') {
                    return showToast('Nenhum exame liberado encontrado para a data, o setor e a faixa de protocolos informados.', 'warning');
                }
                const snapshot = archiveResponse?.snapshot;
                if (archiveResponse?.state !== 'ARCHIVE_READY'
                    || snapshot?.metadata?.archive_only !== true
                    || snapshot?.metadata?.tenant_id !== currentTenantId) {
                    throw new Error('Resposta inválida do mapa de arquivo.');
                }
                const archive = {
                    isArchive: true,
                    tenant_id: currentTenantId,
                    status: 'ARCHIVE',
                    snapshot_version: '2.0',
                    document_snapshot: snapshot
                };
                const inspection = inspectRenderableMapSnapshot(archive, snapshot);
                if (!inspection.hasRenderableExams) {
                    return showToast('Nenhum exame de mapa manual disponível para arquivo neste setor.', 'warning');
                }
                setArchivePreview(archive);
                setLoadingPreview(false);
                showToast('Mapa para arquivo gerado. Confira a prévia e clique em Imprimir arquivo.', 'success');
                return;
            }

            const response = await laboratorioMapasService.gerarLotePorProtocolo({
                tenantId: currentTenantId,
                referenceDate: filters.data,
                sectorId: filters.setor,
                startProtocol: rangeValidation.startProtocol,
                endProtocol: rangeValidation.endProtocol
            });

            const {
                state,
                batch,
                pending_batch_ids,
                printed_batch_ids,
                existing_attendance_exam_ids
            } = response || {};

            const selectedSectorObj = sectoresOptions.find(sec => sec.id === filters.setor);
            const selectedSectorIsHematologia = isHematologiaSectorName(
                selectedSectorObj?.name || (sectorSearchText.includes(' - ') ? sectorSearchText.split(' - ').slice(1).join(' - ') : sectorSearchText)
            );

            if (state === 'NO_RESULTS') {
                showToast(
                    buildNoResultsToastMessage({
                        isHematologia: selectedSectorIsHematologia,
                        hasRange: rangeValidation.hasRange
                    }),
                    'warning'
                );
            } else if (state === 'BATCH_CREATED') {
                const createdInspection = batch?.document_snapshot
                    ? inspectRenderableMapSnapshot(batch, batch.document_snapshot)
                    : null;

                if (batch && batch.id) {
                    setLotes(listaAtual => {
                        const novaLista = listaAtual.filter(l => l.id !== batch.id);
                        return [batch, ...novaLista];
                    });
                    handleSelectLote(batch.id);

                    if (!createdInspection || createdInspection.hasRenderableExams) {
                        showToast('Lote coletivo gerado com sucesso.', 'success');
                        setPendingAutoPrintBatchId(batch.id);
                    } else {
                        const emptyMsg = buildEmptyRenderableMapMessage({
                            isHemoOnlyEmptyMap: createdInspection.isHemoOnlyEmptyMap,
                            isPending: batch.status === 'PENDING'
                        });
                        showToast(emptyMsg.toastMessage, 'warning');
                    }
                } else {
                    showToast('Lote coletivo gerado com sucesso.', 'success');
                }
                await carregarLotes(batch?.id);
                laboratorioMapasService.carregarEstatisticas(currentTenantId).then(setEstatisticas);
            } else if (['EXISTING_PENDING_BATCHES', 'EXISTING_PRINTED_BATCHES', 'EXISTING_PENDING_AND_PRINTED_BATCHES'].includes(state)) {
                const pIds = pending_batch_ids || [];
                const prIds = printed_batch_ids || [];
                const allIds = [...new Set([...pIds, ...prIds].filter(Boolean))];
                const examIdsToConsolidate = Array.isArray(existing_attendance_exam_ids)
                    ? existing_attendance_exam_ids.filter(Boolean)
                    : [];

                if (examIdsToConsolidate.length === 0) {
                    showToast('Não foi possível identificar com segurança os exames elegíveis nos lotes existentes.', 'warning');
                    return;
                }
                
                // Carregar lotes e buscar snapshots faltantes sem modificar nenhum registro no banco
                const dataLotes = (await laboratorioMapasService.listarLotes(currentTenantId)) || [];
                const cachedById = new globalThis.Map(
                    (lotes || []).filter(l => l.document_snapshot).map(l => [l.id, l.document_snapshot])
                );

                for (const item of dataLotes) {
                    if (!item.document_snapshot && cachedById.has(item.id)) {
                        item.document_snapshot = cachedById.get(item.id);
                    }
                }
                
                await Promise.all(allIds.map(async (id) => {
                    let loteAlvo = dataLotes.find(l => l.id === id);
                    if (!loteAlvo || !loteAlvo.document_snapshot) {
                        const detalhes = await laboratorioMapasService.buscarDetalhesLote(currentTenantId, id);
                        if (detalhes) {
                            if (loteAlvo) {
                                Object.assign(loteAlvo, detalhes);
                            } else {
                                dataLotes.push(detalhes);
                            }
                        }
                    }
                }));

                setLotes(dataLotes);

                // Verificar se algum lote participante é v1.0 ou não traz protocolo/atendimento completo em memória
                let requiresAttendanceLookup = false;
                const consolidatedPatientIds = [];

                for (const id of allIds) {
                    const bObj = dataLotes.find(l => l.id === id);
                    if (!bObj?.document_snapshot) {
                        requiresAttendanceLookup = true;
                        continue;
                    }
                    const sObj = typeof bObj.document_snapshot === 'string'
                        ? JSON.parse(bObj.document_snapshot)
                        : bObj.document_snapshot;

                    if (!isProtocolBatch(bObj, sObj)) {
                        requiresAttendanceLookup = true;
                    }

                    for (const p of (sObj?.patients || [])) {
                        if (p?.patient_id) consolidatedPatientIds.push(p.patient_id);
                        for (const ex of (p?.exams || [])) {
                            if (examIdsToConsolidate.includes(ex?.attendance_exam_id)) {
                                if (!ex?.attendance_id || (!ex?.protocol_number && !p?.protocol_number)) {
                                    requiresAttendanceLookup = true;
                                }
                            }
                        }
                    }
                }

                const [namesById, attendanceContext] = await Promise.all([
                    laboratorioMapasService.buscarNomesPacientesPorIds(currentTenantId, consolidatedPatientIds),
                    requiresAttendanceLookup
                        ? laboratorioMapasService.resolverContextoAtendimentosPorExames(currentTenantId, examIdsToConsolidate)
                        : Promise.resolve({ examToAttendanceId: {}, attendancesById: {} })
                ]);

                const mergedNamesMap = { ...patientNamesById, ...(namesById || {}) };
                if (namesById && Object.keys(namesById).length > 0) {
                    setPatientNamesById(prev => ({ ...prev, ...namesById }));
                }

                const { batch: vLote, error: consolidationError } = consolidateMapBatchesByProtocol({
                    allBatchIds: allIds,
                    dateRef: filters.data,
                    sectorId: filters.setor,
                    existingAttendanceExamIds: examIdsToConsolidate,
                    rangeInfo: rangeValidation,
                    lotesData: dataLotes,
                    customNamesMap: mergedNamesMap,
                    attendanceContext
                });
                
                if (vLote) {
                    const virtualInspection = inspectRenderableMapSnapshot(vLote, vLote.document_snapshot);
                    if (!virtualInspection.hasRenderableExams) {
                        const hasPendingVirtual = (vLote.participatingPendingIds?.length || 0) > 0;
                        const emptyMsg = buildEmptyRenderableMapMessage({
                            isHemoOnlyEmptyMap: virtualInspection.isHemoOnlyEmptyMap,
                            isPending: hasPendingVirtual
                        });
                        showToast(emptyMsg.toastMessage, 'warning');
                    } else {
                        showToast('Mapa existente localizado e preparado para impressão.', 'success');
                        handleImprimirDocumento(vLote, mergedNamesMap);
                    }
                } else {
                    showToast(
                        consolidationError || 'Não foi possível montar a impressão consolidada com segurança para os protocolos solicitados.',
                        'warning'
                    );
                }
            } else {
                throw new Error("Não foi possível gerar o lote coletivo.");
            }

        } catch (error) {
            console.error('[Mapas] Erro ao gerar lote:', error);
            const msg = error?.message || error?.details || (archiveMode
                ? 'Não foi possível gerar o mapa para arquivo.'
                : 'Não foi possível gerar o lote coletivo.');
            showToast(msg, 'error');
        } finally {
            setLoadingGen(false);
        }
    };

    const handleImprimirDocumento = (lote, customNamesMap = null) => {
        if (!lote) return;
        if (lote.status === 'CANCELED') {
            return showToast('Não é possível imprimir um lote cancelado.', 'warning');
        }

        const isReimpressao = lote.status === 'PRINTED';
        const snapshot = typeof lote.document_snapshot === 'string' ? JSON.parse(lote.document_snapshot) : lote.document_snapshot;
        const isArchive = lote.isArchive === true && snapshot?.metadata?.archive_only === true;
        if (lote.isArchive && (!isArchive || lote.tenant_id !== currentTenantId
            || snapshot?.metadata?.tenant_id !== currentTenantId
            || !canWriteLaboratorio(tenantLink?.role))) {
            return showToast('Mapa de arquivo inválido ou sem permissão.', 'warning');
        }
        
        if (!snapshot || !snapshot.patients) {
            return showToast('Snapshot do documento corrompido ou ausente.', 'error');
        }

        const inspection = inspectRenderableMapSnapshot(lote, snapshot);
        if (!inspection.hasRenderableExams) {
            const isPendingState = lote.status === 'PENDING'
                || Boolean(lote.isVirtual && lote.participatingPendingIds && lote.participatingPendingIds.length > 0);
            const emptyMsg = buildEmptyRenderableMapMessage({
                isHemoOnlyEmptyMap: inspection.isHemoOnlyEmptyMap,
                isPending: isPendingState
            });
            return showToast(emptyMsg.toastMessage, 'warning');
        }

        const dataHoraImpressao = isArchive
            ? new Date().toLocaleString('pt-BR')
            : `${formatDate(todayDate)} ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
        const htmlContent = buildMapaPrintHtml({
            lote,
            snapshot,
            displayName,
            dataHoraImpressao,
            originUrl: window.location.origin,
            customNamesMap: isArchive ? null : (customNamesMap || patientNamesById),
            notesByAttendanceId: attendanceNotesById
        });

        if (!htmlContent) {
            return showToast('Não há exames renderizáveis para impressão neste lote.', 'warning');
        }

        const printWindow = window.open('', '_blank', 'width=900,height=700');
        if (!printWindow) {
            return showToast('Não foi possível abrir a janela de impressão.', 'error');
        }

        printWindow.document.write(htmlContent);
        printWindow.document.close();

        let didPrint = false;
        const finalizePrint = () => {
            if (didPrint) return;
            didPrint = true;
            printWindow.focus();
            printWindow.print();
        };

        printWindow.onafterprint = () => {
            printWindow.close();
            if (isArchive) return; // Arquivo: nunca marca lote, altera fila ou grava status.
            if (lote.isVirtual) {
                if (lote.participatingPendingIds && lote.participatingPendingIds.length > 0) {
                    setConfirmModal({
                        visible: true,
                        type: 'PRINT_VIRTUAL',
                        batchIds: lote.participatingPendingIds,
                        loteId: null,
                        message: 'Deseja marcar os lotes pendentes utilizados nesta impressão como impressos?'
                    });
                }
            } else if (!isReimpressao) {
                setConfirmModal({
                    visible: true,
                    type: 'PRINT',
                    loteId: lote.id,
                    message: 'Deseja marcar este lote como impresso?'
                });
            }
        };

        printWindow.onload = () => finalizePrint();
        setTimeout(() => finalizePrint(), 600);
    };

    useEffect(() => {
        if (pendingAutoPrintBatchId && selectedLoteId === pendingAutoPrintBatchId && !loadingPreview) {
            const batchToPrint = lotes.find(l => l.id === pendingAutoPrintBatchId);
            if (batchToPrint && batchToPrint.document_snapshot && previewRef.current) {
                setPendingAutoPrintBatchId(null);
                requestAnimationFrame(() => {
                    setTimeout(() => {
                        try {
                            handleImprimirDocumento(batchToPrint);
                        } catch (err) {
                            console.error("[Mapas] Auto print failed:", err);
                            showToast("O lote foi gerado, mas não foi possível abrir a impressão automaticamente. Use o botão Imprimir.", "warning");
                        }
                    }, 50);
                });
            }
        }
    }, [pendingAutoPrintBatchId, selectedLoteId, lotes, loadingPreview]);

    const handleConfirmarImpressao = async () => {
        if (!confirmModal.loteId && (!confirmModal.batchIds || confirmModal.batchIds.length === 0)) return;
        setLoadingAction(true);
        try {
            if (confirmModal.type === 'PRINT_VIRTUAL') {
                const validBatchIds = [];
                for (const bId of (confirmModal.batchIds || [])) {
                    let bObj = lotes.find(l => l.id === bId);
                    if (!bObj || !bObj.document_snapshot) {
                        const detalhes = await laboratorioMapasService.buscarDetalhesLote(currentTenantId, bId);
                        if (detalhes) bObj = { ...(bObj || {}), ...detalhes };
                    }
                    if (bObj && inspectRenderableMapSnapshot(bObj, bObj.document_snapshot).hasRenderableExams) {
                        validBatchIds.push(bId);
                    }
                }

                if (validBatchIds.length === 0) {
                    setConfirmModal({ visible: false, type: '', loteId: null, message: '', batchIds: [] });
                    showToast('Não é permitido confirmar a impressão de lotes sem exames renderizáveis.', 'warning');
                    return;
                }

                for (const bId of validBatchIds) {
                    await laboratorioMapasService.marcarLoteComoImpresso({ tenantId: currentTenantId, batchId: bId });
                }
                showToast('Lotes marcados como impressos.', 'success');
            } else {
                let targetLote = lotes.find(l => l.id === confirmModal.loteId);
                if (!targetLote || !targetLote.document_snapshot) {
                    const detalhes = await laboratorioMapasService.buscarDetalhesLote(currentTenantId, confirmModal.loteId);
                    if (detalhes) targetLote = { ...(targetLote || {}), ...detalhes };
                }

                if (!targetLote || !inspectRenderableMapSnapshot(targetLote, targetLote.document_snapshot).hasRenderableExams) {
                    setConfirmModal({ visible: false, type: '', loteId: null, message: '', batchIds: [] });
                    showToast('Não é permitido confirmar a impressão de um lote sem exames renderizáveis.', 'warning');
                    return;
                }

                await laboratorioMapasService.marcarLoteComoImpresso({
                    tenantId: currentTenantId,
                    batchId: confirmModal.loteId
                });
                showToast('Lote marcado como impresso.', 'success');
            }
            await carregarLotes();
            laboratorioMapasService.carregarEstatisticas(currentTenantId).then(setEstatisticas);
            setConfirmModal({ visible: false, type: '', loteId: null, message: '', batchIds: [] });
        } catch (error) {
            showToast(error?.message || 'Erro ao marcar lote.', 'error');
        } finally {
            setLoadingAction(false);
        }
    };

    const handleSolicitarCancelamento = (loteId) => {
        setConfirmModal({
            visible: true,
            type: 'CANCEL',
            loteId: loteId,
            message: 'Este lote será cancelado e seus exames ficarão disponíveis para uma nova geração. O histórico do lote será mantido.'
        });
    };

    const handleConfirmarCancelamento = async () => {
        if (!confirmModal.loteId) return;
        setLoadingAction(true);
        try {
            await laboratorioMapasService.cancelarLote({
                tenantId: currentTenantId,
                batchId: confirmModal.loteId
            });
            showToast('Lote cancelado e exames liberados.', 'success');
            await carregarLotes();
            laboratorioMapasService.carregarEstatisticas(currentTenantId).then(setEstatisticas);
            setConfirmModal({ visible: false, type: '', loteId: null, message: '', batchIds: [] });
        } catch (error) {
            showToast(error?.message || 'Erro ao cancelar lote.', 'error');
        } finally {
            setLoadingAction(false);
        }
    };

    const formatDateTime = (dtStr) => {
        if (!dtStr) return '';
        const d = new Date(dtStr);
        return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
    };

    const getStatusInfo = (status) => {
        switch (status) {
            case 'PENDING': return { text: 'Pronto para imprimir', cls: 'status-pending' };
            case 'PRINTED': return { text: 'Impresso', cls: 'status-printed' };
            case 'CANCELED': return { text: 'Cancelado', cls: 'status-canceled' };
            default: return { text: status, cls: '' };
        }
    };

    // Filtro local na lista
    const filteredLotes = lotes.filter(l => listFilterState === 'TODOS' || l.status === listFilterState);
    const selectedLote = archiveMode && archivePreview?.tenant_id === currentTenantId
        && canWriteLaboratorio(tenantLink?.role)
        ? archivePreview
        : lotes.find(l => l.id === selectedLoteId);
    let previewSnap = null;
    if (selectedLote && selectedLote.document_snapshot) {
        previewSnap = typeof selectedLote.document_snapshot === 'string' ? JSON.parse(selectedLote.document_snapshot) : selectedLote.document_snapshot;
    }

    const previewUsesProtocolLayout = selectedLote && previewSnap ? isProtocolBatch(selectedLote, previewSnap) : false;
    const previewInspection = selectedLote && previewSnap ? inspectRenderableMapSnapshot(selectedLote, previewSnap) : null;
    const previewHasRenderableExams = Boolean(previewInspection?.hasRenderableExams);

    // Calcula resumo dinâmico
    let totalPacientes = 0;
    let totalExames = 0;
    let pendentes = 0;
    let impressos = 0;

    if (selectedLote && previewSnap) {
        totalPacientes = previewSnap.patients?.length || 0;
        totalExames = previewSnap.patients?.reduce((acc, p) => acc + (p.exams?.length || 0), 0) || 0;
        if (selectedLote.status === 'PENDING') pendentes = 1;
        if (selectedLote.status === 'PRINTED') impressos = 1;
    } else {
        totalPacientes = estatisticas.pacientes;
        totalExames = estatisticas.exames;
        pendentes = estatisticas.pendentes;
        impressos = estatisticas.impressos;
    }

    const isConfirmPrintType = confirmModal.type === 'PRINT' || confirmModal.type === 'PRINT_VIRTUAL';

    return (
        <div className="laboratorio-mapas lab-mapas-container">
            {toast.visible && (
                <div style={{ position: 'fixed', bottom: '20px', right: '20px', zIndex: 10000, background: toast.type === 'success' ? '#10b981' : '#ef4444', color: '#fff', padding: '12px 24px', borderRadius: '8px', boxShadow: '0 10px 15px -3px rgba(0, 0, 0, 0.1)', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 500 }}>
                    {toast.type === 'success' ? <CheckCircle2 size={20} /> : <AlertCircle size={20} />}
                    {toast.message}
                </div>
            )}

            {/* Modal de Confirmação e Escolha */}
            {confirmModal.visible && (
                <div className="lab-modal-overlay">
                    <div className="lab-modal" style={confirmModal.type === 'CHOICE' ? { minWidth: '600px', maxWidth: '800px' } : {}}>
                        <h3 className="lab-modal-title">
                            {confirmModal.type === 'CHOICE' ? 'Lotes encontrados' : 'Confirmação'}
                        </h3>
                        <p className="lab-modal-body">
                            {confirmModal.type === 'CHOICE' 
                                ? 'Os exames desta consulta estão distribuídos em mais de um lote. Selecione o lote que deseja imprimir.' 
                                : confirmModal.message}
                        </p>
                        
                        {confirmModal.type === 'CHOICE' && confirmModal.batchIds && confirmModal.batchIds.length > 0 && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '15px', maxHeight: '400px', overflowY: 'auto' }}>
                                {confirmModal.batchIds.map(bId => {
                                    const bData = lotes.find(l => l.id === bId);
                                    if (!bData) return null;
                                    
                                    const snapInfo = typeof bData.document_snapshot === 'string' ? JSON.parse(bData.document_snapshot) : (bData.document_snapshot || {});
                                    const secName = snapInfo?.metadata?.sector?.name || bData.sector_name || 'Setor';
                                    const patCount = snapInfo?.patients?.length || bData.patient_count || 0;
                                    const exCount = snapInfo?.patients?.reduce((acc, p) => acc + (p.exams?.length || 0), 0) || bData.exam_count || 0;
                                    const rangeLabel = formatBatchRangeLabel(bData, snapInfo);
                                    const isV2Item = isProtocolBatch(bData, snapInfo);
                                    const countUnitLabel = isV2Item ? (patCount === 1 ? 'atendimento' : 'atendimentos') : 'pacientes';
                                    const statusObj = getStatusInfo(bData.status);

                                    return (
                                        <div key={bId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px', border: '1px solid #e2e8f0', borderRadius: '6px', background: '#f8fafc' }}>
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.85rem' }}>
                                                <div style={{ fontWeight: 600, color: '#1e293b' }}>{secName} <span style={{color: '#94a3b8', margin: '0 4px', fontWeight: 'normal'}}>•</span> {formatDate(bData.reference_date)}</div>
                                                <div style={{ color: '#475569' }}>{rangeLabel} <span style={{color: '#94a3b8', margin: '0 4px'}}>•</span> {patCount} {countUnitLabel} <span style={{color: '#94a3b8', margin: '0 4px'}}>•</span> {exCount} exames</div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                    <span className={`lab-status-tag ${statusObj.cls}`} style={{ padding: '2px 6px', fontSize: '0.7rem' }}>{statusObj.text}</span>
                                                    <span style={{ color: '#94a3b8', fontSize: '0.75rem' }}>Gerado em: {formatDateTime(bData.generated_at)}</span>
                                                </div>
                                            </div>
                                            <div>
                                                <button 
                                                    className={`lab-btn lab-btn-sm ${bData.status === 'PENDING' ? 'lab-btn-primary' : 'lab-btn-success'}`}
                                                    onClick={() => {
                                                        handleSelectLote(bData.id);
                                                        setPendingAutoPrintBatchId(bData.id);
                                                        setConfirmModal({ visible: false, type: '', loteId: null, message: '', batchIds: [] });
                                                    }}
                                                >
                                                    <Printer size={14} /> {bData.status === 'PENDING' ? 'Imprimir' : 'Reimprimir'}
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        <div className="lab-modal-actions" style={confirmModal.type === 'CHOICE' ? { marginTop: '20px' } : {}}>
                            <button className="lab-btn lab-btn-outline" onClick={() => setConfirmModal({ visible: false, type: '', loteId: null, message: '', batchIds: [] })} disabled={loadingAction}>
                                {confirmModal.type === 'CHOICE' ? 'Cancelar' : isConfirmPrintType ? 'Manter como pendente' : 'Manter lote'}
                            </button>
                            {isConfirmPrintType && (
                                <button className="lab-btn lab-btn-success" onClick={handleConfirmarImpressao} disabled={loadingAction}>
                                    {loadingAction ? <Loader2 size={16} className="animate-spin" /> : (confirmModal.type === 'PRINT_VIRTUAL' ? 'Marcar lotes como impressos' : 'Marcar como impresso')}
                                </button>
                            )}
                            {confirmModal.type === 'CANCEL' && (
                                <button className="lab-btn lab-btn-danger" onClick={handleConfirmarCancelamento} disabled={loadingAction}>
                                    {loadingAction ? <Loader2 size={16} className="animate-spin" /> : 'Cancelar lote'}
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}

            <header className="lab-mapas-header">
                <div>
                    <h1 className="lab-title">Mapas</h1>
                    <p className="lab-subtitle">Geração coletiva de mapas de trabalho por setor e faixa de protocolos</p>
                </div>
                <div className="lab-header-actions">
                </div>
            </header>

            <div className="lab-card lab-filters-card">
                <div className="lab-filters-grid">
                    <div className="lab-filter-item">
                        <label>{import.meta.env.VITE_LAB_RECOLETA_ENABLED === 'true' ? 'Data da coleta' : 'Data'}</label>
                        <input
                            type="date"
                            value={filters.data}
                            onChange={(e) => setFilters({ ...filters, data: e.target.value })}
                            ref={dataRef}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    if (setorInputRef.current) setorInputRef.current.focus();
                                }
                            }}
                        />
                    </div>
                    <div className="lab-filter-item">
                        <label>Setor</label>
                        <input 
                            type="text"
                            placeholder="Selecione um setor"
                            value={sectorSearchText}
                            onChange={(e) => {
                                setSectorSearchText(e.target.value);
                                setFilters({ ...filters, setor: '' });
                                setShowSectorOptions(true);
                                setHighlightedIndex(0);
                            }}
                            onFocus={() => {
                                setShowSectorOptions(true);
                                setHighlightedIndex(0);
                            }}
                            onBlur={() => {
                                setTimeout(() => setShowSectorOptions(false), 200);
                            }}
                            ref={setorInputRef}
                            onKeyDown={(e) => {
                                if (e.key === 'ArrowDown') {
                                    e.preventDefault();
                                    if (!showSectorOptions) setShowSectorOptions(true);
                                    setHighlightedIndex(prev => prev < filteredSectors.length - 1 ? prev + 1 : prev);
                                } else if (e.key === 'ArrowUp') {
                                    e.preventDefault();
                                    setHighlightedIndex(prev => prev > 0 ? prev - 1 : 0);
                                } else if (e.key === 'Escape') {
                                    setShowSectorOptions(false);
                                    setHighlightedIndex(-1);
                                } else if (e.key === 'Enter') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    if (showSectorOptions && filteredSectors.length > 0) {
                                        const idx = highlightedIndex >= 0 ? highlightedIndex : 0;
                                        const sec = filteredSectors[idx];
                                        if (sec) handleSelectSector(sec);
                                    } else if (!showSectorOptions && filters.setor) {
                                        if (protocoloInicialRef.current) protocoloInicialRef.current.focus();
                                    }
                                }
                            }}
                        />
                        {showSectorOptions && createPortal(
                            <div 
                                className="lab-mapas-sector-options"
                                style={{
                                    position: 'fixed',
                                    top: sectorOptionsPosition.top + 4,
                                    left: sectorOptionsPosition.left,
                                    width: sectorOptionsPosition.width,
                                    backgroundColor: 'white',
                                    border: '1px solid #cbd5e1',
                                    borderRadius: '8px',
                                    boxShadow: '0 4px 10px rgba(0, 0, 0, 0.1)',
                                    maxHeight: '200px',
                                    overflowY: 'auto',
                                    zIndex: 9999
                                }}
                            >
                                {filteredSectors.length > 0 ? filteredSectors.map((sec, idx) => (
                                    <div 
                                        key={sec.id}
                                        className={`lab-mapas-sector-option ${idx === highlightedIndex ? 'lab-mapas-sector-option-active' : ''}`}
                                        onMouseDown={(e) => {
                                            e.preventDefault();
                                            handleSelectSector(sec);
                                        }}
                                    >
                                        {sec.code ? `${sec.code} - ${sec.name}` : sec.name}
                                    </div>
                                )) : (
                                    <div className="lab-mapas-sector-option" style={{ color: '#64748b' }}>Nenhum setor encontrado</div>
                                )}
                            </div>,
                            document.body
                        )}
                    </div>
                    <div className="lab-filter-item">
                        <label>Protocolo Inicial</label>
                        <input
                            type="text"
                            placeholder="Opcional (ex: 2026-5643)"
                            value={filters.protocoloInicial}
                            onChange={(e) => setFilters({ ...filters, protocoloInicial: e.target.value })}
                            ref={protocoloInicialRef}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    if (protocoloFinalRef.current) protocoloFinalRef.current.focus();
                                }
                            }}
                        />
                    </div>
                    <div className="lab-filter-item">
                        <label>Protocolo Final</label>
                        <input
                            type="text"
                            placeholder="Opcional (ex: 2026-5660)"
                            value={filters.protocoloFinal}
                            onChange={(e) => setFilters({ ...filters, protocoloFinal: e.target.value })}
                            ref={protocoloFinalRef}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    if (gerarBtnRef.current) gerarBtnRef.current.focus();
                                    handleGerarLote();
                                }
                            }}
                        />
                    </div>
                    <div className="lab-filters-actions">
                        {canWriteLaboratorio(tenantLink?.role) && (
                            <button className="lab-btn lab-btn-primary" onClick={handleGerarLote} disabled={loadingGen} ref={gerarBtnRef}>
                                {loadingGen ? <Loader2 size={16} className="animate-spin" /> : <MapIcon size={16} />} 
                                {archiveMode ? 'Gerar arquivo' : 'Gerar mapa'}
                            </button>
                        )}
                    </div>
                </div>
                {canWriteLaboratorio(tenantLink?.role) && (
                    <div style={{ marginTop: '12px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px 12px' }}>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.875rem', fontWeight: 600, color: '#334155' }}>
                            <input
                                type="checkbox"
                                checked={archiveMode}
                                disabled={loadingGen}
                                onChange={(e) => {
                                    archiveRequestRef.current += 1;
                                    setArchiveMode(e.target.checked);
                                    setArchivePreview(null);
                                    if (e.target.checked) {
                                        setSelectedLoteId(null);
                                        setPendingAutoPrintBatchId(null);
                                    }
                                }}
                                style={{ width: '16px', height: '16px', margin: 0, accentColor: '#2563eb' }}
                            />
                            Mapa para arquivo (exames já liberados)
                        </label>
                        {archiveMode && (
                            <span style={{ fontSize: '0.8rem', color: '#475569' }}>
                                Somente liberados. Informe a faixa de protocolos. Não cria lote operacional.
                            </span>
                        )}
                    </div>
                )}
            </div>

            <div className="lab-summary-row">
                <div className="lab-summary-mini-card">
                    <div className="lab-summary-mini-icon" style={{ backgroundColor: '#8b5cf615', color: '#8b5cf6' }}><User size={20} /></div>
                    <div className="lab-summary-mini-info">
                        <span className="lab-summary-mini-value">{totalPacientes}</span>
                        <span className="lab-summary-mini-label">{selectedLote && previewUsesProtocolLayout ? 'Atendimentos' : 'Pacientes'}</span>
                    </div>
                </div>
                <div className="lab-summary-mini-card">
                    <div className="lab-summary-mini-icon" style={{ backgroundColor: '#10b98115', color: '#10b981' }}><Activity size={20} /></div>
                    <div className="lab-summary-mini-info">
                        <span className="lab-summary-mini-value">{totalExames}</span>
                        <span className="lab-summary-mini-label">Exames</span>
                    </div>
                </div>
                <div className="lab-summary-mini-card">
                    <div className="lab-summary-mini-icon" style={{ backgroundColor: '#f59e0b15', color: '#f59e0b' }}><FileText size={20} /></div>
                    <div className="lab-summary-mini-info">
                        <span className="lab-summary-mini-value">{pendentes}</span>
                        <span className="lab-summary-mini-label">Pendentes</span>
                    </div>
                </div>
                <div className="lab-summary-mini-card">
                    <div className="lab-summary-mini-icon" style={{ backgroundColor: '#3b82f615', color: '#3b82f6' }}><Printer size={20} /></div>
                    <div className="lab-summary-mini-info">
                        <span className="lab-summary-mini-value">{impressos}</span>
                        <span className="lab-summary-mini-label">Impressos</span>
                    </div>
                </div>
            </div>

            <div className="lab-mapas-layout">
                {/* Lista de Lotes Históricos */}
                <div className="lab-card lab-mapas-list-card">
                    <div className="lab-card-header">
                        <h3 className="lab-card-title"><MapIcon size={18} /> Lotes Gerados</h3>
                    </div>
                    <div className="lab-list-filters">
                        <select value={listFilterState} onChange={(e) => setListFilterState(e.target.value)}>
                            <option value="TODOS">Todos os Status</option>
                            <option value="PENDING">Pendentes</option>
                            <option value="PRINTED">Impressos</option>
                            <option value="CANCELED">Cancelados</option>
                        </select>
                    </div>
                    <div className="lab-list-container">
                        {loadingList ? (
                            <div className="empty-state"><Loader2 size={24} className="animate-spin" /> Carregando lotes...</div>
                        ) : filteredLotes.length === 0 ? (
                            <div className="empty-state">Nenhum lote foi gerado até o momento.</div>
                        ) : (
                            filteredLotes.map(lote => {
                                const snapInfo = typeof lote.document_snapshot === 'string' ? JSON.parse(lote.document_snapshot) : (lote.document_snapshot || {});
                                const secName = snapInfo?.metadata?.sector?.name || lote.sector_name || 'Setor';
                                const patCount = snapInfo?.patients?.length || lote.patient_count || 0;
                                const exCount = snapInfo?.patients?.reduce((acc, p) => acc + (p.exams?.length || 0), 0) || lote.exam_count || 0;
                                const rangeLabel = formatBatchRangeLabel(lote, snapInfo);
                                const isV2Item = isProtocolBatch(lote, snapInfo);
                                const countUnitLabel = isV2Item ? (patCount === 1 ? 'atendimento' : 'atendimentos') : 'pacientes';
                                const statusObj = getStatusInfo(lote.status);

                                return (
                                    <div key={lote.id} className={`lab-list-item ${selectedLoteId === lote.id ? 'selected' : ''}`} onClick={() => handleSelectLote(lote.id)}>
                                        <div className="lab-item-header">
                                            <span className="lab-item-sector">{secName}</span>
                                            <span className="lab-item-date">{formatDateTime(lote.generated_at)}</span>
                                        </div>
                                        <div className="lab-item-body">
                                            <div>{formatDate(lote.reference_date)} <span style={{color: '#94a3b8', margin: '0 4px'}}>•</span> {rangeLabel}</div>
                                            <div>{patCount} {countUnitLabel} <span style={{color: '#94a3b8', margin: '0 4px'}}>•</span> {exCount} exames</div>
                                        </div>
                                        <div className="lab-item-footer">
                                            <span className={`lab-status-tag ${statusObj.cls}`}>{statusObj.text}</span>
                                            <div className="lab-item-actions">
                                                <button className="lab-icon-btn lab-text-primary" title="Visualizar" onClick={(e) => { e.stopPropagation(); handleSelectLote(lote.id); }}><Eye size={16} /></button>
                                                {lote.status === 'PENDING' && (
                                                    <>
                                                        <button className="lab-icon-btn lab-text-gray" title="Imprimir" onClick={(e) => { e.stopPropagation(); handleSelectLote(lote.id); if (lote.document_snapshot) handleImprimirDocumento(lote); else setPendingAutoPrintBatchId(lote.id); }}><Printer size={16} /></button>
                                                        {canWriteLaboratorio(tenantLink?.role) && (
                                                            <button className="lab-icon-btn lab-text-gray" title="Cancelar Lote" onClick={(e) => { e.stopPropagation(); handleSolicitarCancelamento(lote.id); }}><XCircle size={16} /></button>
                                                        )}
                                                    </>
                                                )}
                                                {lote.status === 'PRINTED' && (
                                                    <button className="lab-icon-btn lab-text-success" title="Reimprimir" onClick={(e) => { e.stopPropagation(); handleSelectLote(lote.id); if (lote.document_snapshot) handleImprimirDocumento(lote); else setPendingAutoPrintBatchId(lote.id); }}><Printer size={16} /></button>
                                                )}
                                            </div>
                                        </div>
                                    </div>
                                );
                            })
                        )}
                    </div>
                </div>

                {/* Prévia */}
                <div className="lab-print-preview-container" ref={previewRef}>
                    <div className="lab-print-actions" style={selectedLote?.isArchive ? { flexWrap: 'wrap', gap: '8px' } : undefined}>
                        <span className="lab-preview-title">{selectedLote?.isArchive ? 'Prévia do Mapa para Arquivo' : 'Prévia do Lote'}</span>
                        <div className="lab-preview-btn-group">
                            {selectedLote?.isArchive && (
                                <button
                                    className="lab-btn lab-btn-sm lab-btn-primary"
                                    onClick={() => handleImprimirDocumento(selectedLote)}
                                    disabled={!previewHasRenderableExams}
                                >
                                    <Printer size={14} /> Imprimir arquivo
                                </button>
                            )}
                            {selectedLote?.status === 'PENDING' && previewInspection && !previewHasRenderableExams && canWriteLaboratorio(tenantLink?.role) && (
                                <button
                                    className="lab-btn lab-btn-sm lab-btn-danger"
                                    onClick={() => handleSolicitarCancelamento(selectedLote.id)}
                                >
                                    <XCircle size={14} /> Cancelar lote
                                </button>
                            )}
                            {selectedLote?.status === 'PENDING' && (
                                <button
                                    className="lab-btn lab-btn-sm lab-btn-primary"
                                    onClick={() => handleImprimirDocumento(selectedLote)}
                                    disabled={Boolean(previewInspection && !previewHasRenderableExams)}
                                    title={previewInspection && !previewHasRenderableExams ? 'Impressão bloqueada: lote sem exames manuais renderizáveis' : 'Imprimir mapa'}
                                >
                                    <Printer size={14} /> Imprimir
                                </button>
                            )}
                            {selectedLote?.status === 'PRINTED' && (
                                <button
                                    className="lab-btn lab-btn-sm lab-btn-success"
                                    onClick={() => handleImprimirDocumento(selectedLote)}
                                    disabled={Boolean(previewInspection && !previewHasRenderableExams)}
                                    title={previewInspection && !previewHasRenderableExams ? 'Reimpressão bloqueada: lote sem exames manuais renderizáveis' : 'Reimprimir mapa'}
                                >
                                    <Printer size={14} /> Reimprimir
                                </button>
                            )}
                        </div>
                    </div>
                    
                    <div className="lab-preview-content">
                        {!selectedLote ? (
                            <div className="empty-state" style={{ marginTop: '4rem', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem' }}>
                                <span>Selecione um lote para visualizar o mapa coletivo.</span>
                                <FileText size={32} style={{ color: '#cbd5e1', strokeWidth: 1.5 }} />
                            </div>
                        ) : loadingPreview ? (
                            <div className="empty-state"><Loader2 size={24} className="animate-spin" /> Carregando prévia...</div>
                        ) : !previewSnap || !previewSnap.patients ? (
                            <div className="empty-state">Lote sem snapshot válido.</div>
                        ) : !previewHasRenderableExams ? (
                            (() => {
                                const emptyInfo = buildEmptyRenderableMapMessage({
                                    isHemoOnlyEmptyMap: Boolean(previewInspection?.isHemoOnlyEmptyMap),
                                    isPending: selectedLote.status === 'PENDING'
                                });
                                return (
                                    <div
                                        className="lab-empty-renderable-notice"
                                        style={{
                                            maxWidth: '620px',
                                            margin: '3rem auto',
                                            background: '#ffffff',
                                            border: '1px solid #fcd34d',
                                            borderLeft: '4px solid #f59e0b',
                                            borderRadius: '10px',
                                            padding: '1.5rem',
                                            boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: '0.75rem',
                                            color: '#1e293b'
                                        }}
                                    >
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', fontWeight: 700, fontSize: '1rem', color: '#92400e' }}>
                                            <AlertCircle size={20} style={{ color: '#d97706', flexShrink: 0 }} />
                                            <span>{emptyInfo.title}</span>
                                        </div>
                                        <p style={{ margin: 0, fontSize: '0.9rem', lineHeight: 1.5, color: '#334155' }}>
                                            {emptyInfo.description}
                                        </p>
                                        <p style={{ margin: 0, fontSize: '0.88rem', lineHeight: 1.5, fontWeight: 600, color: selectedLote.status === 'PENDING' ? '#b45309' : '#475569' }}>
                                            {emptyInfo.guidance}
                                        </p>
                                        {selectedLote.status === 'PENDING' && canWriteLaboratorio(tenantLink?.role) && (
                                            <div style={{ marginTop: '0.5rem' }}>
                                                <button
                                                    className="lab-btn lab-btn-danger"
                                                    onClick={() => handleSolicitarCancelamento(selectedLote.id)}
                                                >
                                                    <XCircle size={16} /> Cancelar lote pendente
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                );
                            })()
                        ) : (
                            <div className="lab-paper-mock">
                                <div className="lab-paper-header">
                                    <div className="header-top">
                                        <div className="mapa-laboratorio-container">
                                            <div className="mapa-laboratorio-l1">LABORATÓRIO MUNICIPAL</div>
                                            <div className="mapa-laboratorio-l2">Lindoberg Cândido de Souza</div>
                                        </div>
                                        <div className="header-logos">
                                            <img src="/logo-prefeitura-pb.jpg" alt="Prefeitura" className="mapa-print-logo-prefeitura" onError={(e) => { e.currentTarget.style.display='none'; }} />
                                            <img src="/logo-laboratorio-pb.jpg" alt="Laboratório" className="mapa-print-logo-laboratorio" onError={(e) => { e.currentTarget.style.display='none'; }} />
                                        </div>
                                    </div>
                                    <div className="header-bottom">
                                        <h2>{selectedLote.isArchive ? 'MAPA DE TRABALHO — ARQUIVO' : 'MAPA DE TRABALHO COLETIVO'}</h2>
                                        {selectedLote.isArchive && (
                                            <div style={{ fontSize: '0.8rem', margin: '6px 0', color: '#334155' }}>
                                                <strong>EMISSÃO RETROATIVA — EXAMES JÁ LIBERADOS</strong>
                                                <div>Reconstituído em {formatDateTime(previewSnap.metadata?.generated_at)} a partir do cadastro atual. Campos de trabalho em branco; não substitui o laudo.</div>
                                            </div>
                                        )}
                                        <span className="lab-paper-sector-badge">SETOR: {(previewSnap.metadata?.sector?.name || 'DESCONHECIDO').toUpperCase()} | DATA REF: {formatDate(previewSnap.metadata?.reference_date)}</span>
                                    </div>
                                </div>

                                {(() => {
                                    const renderHistoryItem = (histArray, index) => {
                                        if (!histArray || histArray.length <= index) return null;
                                        const h = histArray[index];
                                        if (!h) return null;
                                        const rawVal = h.value_numeric !== null && h.value_numeric !== undefined && h.value_numeric !== ''
                                            ? h.value_numeric
                                            : (h.value_text || h.observation || '');
                                        const val = String(rawVal).trim();
                                        if (!val) return null;
                                        let displayVal = val;
                                        const numericMatch = displayVal.match(/^([<>]?\s*[\d.,]+)\s+[a-zA-Z/%µ].*$/);
                                        if (numericMatch && numericMatch[1]) {
                                            displayVal = numericMatch[1];
                                        }
                                        return (
                                            <span className="hist-item">
                                                {formatDate(h.date)} &rarr; {displayVal}
                                            </span>
                                        );
                                    };

                                    const rawSectorName = previewSnap.metadata?.sector?.name || '';
                                    const sectorName = rawSectorName.trim().toUpperCase();
                                    const isUrinalise = sectorName === 'URINÁLISE' || sectorName === 'URINALISE';
                                    const blocksToRender = prepareBlocksForRender(previewSnap, previewUsesProtocolLayout);

                                    return blocksToRender.map((pat, idx) => {
                                        const resolvedObs = resolveBlockObservation(pat, previewUsesProtocolLayout, attendanceNotesById);
                                        const resolvedName = resolvePatientDisplayName(pat, selectedLote.isArchive ? null : patientNamesById);
                                        const protocolDisplay = formatProtocolDisplay(pat.protocol_number, 'Não informado');
                                        const secondaryCode = pat?.code !== null && pat?.code !== undefined && String(pat.code).trim() !== ''
                                            ? String(pat.code).trim()
                                            : null;
                                        const blockKey = pat?.attendance_id || `${pat?.patient_id || idx}_${idx}`;
                                        
                                        const examesVisiveis = filterRenderableExamsForMap(pat.exams, rawSectorName);

                                        if (examesVisiveis.length === 0) return null;

                                        const deduplicatedExams = deduplicateExamsForPrint(examesVisiveis);

                                        if (isUrinalise) {
                                            return (
                                                <div key={blockKey} className="lab-patient-block lab-urinalise-compact">
                                                    <div className="lab-urinalise-header">
                                                        <div className="u-header-main">
                                                            <div className="u-patient-identification">
                                                                {previewUsesProtocolLayout ? (
                                                                    <span className="u-protocol">PROT. {protocolDisplay}</span>
                                                                ) : (
                                                                    <span className="u-code">CÓD. {pat.code}</span>
                                                                )}
                                                                <span className="u-name">{resolvedName}</span>
                                                            </div>
                                                            <div className="u-patient-demographics">
                                                                <span className="u-age">{pat.age_at_generation}</span>
                                                                <span className="u-sex">{pat.sex}</span>
                                                            </div>
                                                        </div>
                                                        <div className="u-header-sub">
                                                            {previewUsesProtocolLayout && secondaryCode && (
                                                                <>
                                                                    <span className="u-patient-code-sec">Cód. Pac.: {secondaryCode}</span>
                                                                    <span className="u-sep">|</span>
                                                                </>
                                                            )}
                                                            <span>Origem: {pat.origin}</span>
                                                            <span className="u-sep">|</span>
                                                            <span>Médico: {pat.doctor || 'NÃO INFORMADO'}</span>
                                                        </div>
                                                        {resolvedObs && (
                                                            <div className="u-header-obs">
                                                                <strong>Observação:</strong> {resolvedObs}
                                                            </div>
                                                        )}
                                                    </div>
                                                    {deduplicatedExams.map((ex, eIdx) => (
                                                        <div key={ex.attendance_exam_id || eIdx} className="lab-urinalise-exam">
                                                            <div className="u-exam-title">{ex.name.toUpperCase()}</div>
                                                            <div className="u-exam-grid">
                                                                {ex.parameters && ex.parameters.length > 0 ? (
                                                                    (() => {
                                                                        const col1Keys = ['VOLUME', 'DENSIDADE', 'CORPO', 'CETONICO', 'CETÔNICO', 'BILIRRUBINA', 'EPITELIAIS', 'HEMÁCIAS', 'HEMACIAS', 'CRISTAIS'];
                                                                        const col2Keys = ['COR', 'PH', 'GLICOSE', 'SANGUE', 'HEMOGLOBINA', 'FILAMENTO', 'BACTÉRIA', 'BACTERIA', 'LEVEDUR'];
                                                                        
                                                                        const getCol = (name) => {
                                                                            const n = String(name || '').toUpperCase();
                                                                            if (n.includes('OBSERVA')) return 4;
                                                                            if (col1Keys.some(k => n.includes(k))) return 1;
                                                                            if (col2Keys.some(k => n.includes(k))) return 2;
                                                                            return 3;
                                                                        };

                                                                        const col1 = [];
                                                                        const col2 = [];
                                                                        const col3 = [];
                                                                        const obs = [];
                                                                        
                                                                        ex.parameters.forEach(p => {
                                                                            const c = getCol(p.name);
                                                                            if (c === 1) col1.push(p);
                                                                            else if (c === 2) col2.push(p);
                                                                            else if (c === 4) obs.push(p);
                                                                            else col3.push(p);
                                                                        });
                                                                        
                                                                        const maxRows = Math.max(col1.length, col2.length, col3.length);
                                                                        const sortedParams = [];
                                                                        for (let i = 0; i < maxRows; i++) {
                                                                            if (col1[i]) sortedParams.push({ ...col1[i] });
                                                                            else sortedParams.push({ name: '', _empty: true });
                                                                            
                                                                            if (col2[i]) sortedParams.push({ ...col2[i] });
                                                                            else sortedParams.push({ name: '', _empty: true });
                                                                            
                                                                            if (col3[i]) sortedParams.push({ ...col3[i] });
                                                                            else sortedParams.push({ name: '', _empty: true });
                                                                        }
                                                                        
                                                                        sortedParams.push(...obs);
                                                                        
                                                                        return sortedParams.map((p, pIdx) => {
                                                                            if (p._empty) return <div key={`empty-${pIdx}`} style={{ visibility: 'hidden' }}></div>;
                                                                            const isObs = String(p.name || '').toUpperCase().includes('OBSERVA');
                                                                            return (
                                                                                <div key={pIdx} className={`u-param-item ${isObs ? 'u-param-obs' : ''}`}>
                                                                                    <span className="u-param-label">{p.name}:</span>
                                                                                    <div className="u-param-line"></div>
                                                                                </div>
                                                                            );
                                                                        });
                                                                    })()
                                                                ) : (
                                                                    <div className="u-param-item u-param-obs">
                                                                        <span className="u-param-label">Resultado:</span>
                                                                        <div className="u-param-line"></div>
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            );
                                        }

                                        return (
                                            <div key={blockKey} className="lab-patient-block">
                                                <div className="lab-patient-header" style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'flex-start' }}>
                                                    {previewUsesProtocolLayout ? (
                                                        <div className="lab-patient-id-line">
                                                            <div className="lab-patient-primary-group">
                                                                <span className="lab-protocol-highlight">PROT. {protocolDisplay}</span> — <span>{resolvedName}</span>
                                                            </div>
                                                            {secondaryCode && (
                                                                <span className="lab-patient-code-secondary">Cód. Pac.: {secondaryCode}</span>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <div style={{ wordBreak: 'break-word', color: '#1e293b' }}>
                                                            <span style={{ fontWeight: 700 }}>CÓD. {pat.code}</span> — <span>{resolvedName}</span>
                                                        </div>
                                                    )}
                                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', fontSize: '0.8rem', color: '#475569' }}>
                                                        <span>{pat.age_at_generation}</span>
                                                        <span style={{ color: '#94a3b8' }}>|</span>
                                                        <span>{pat.sex}</span>
                                                        <span style={{ color: '#94a3b8' }}>|</span>
                                                        <span>Origem: {pat.origin}</span>
                                                        <span style={{ color: '#94a3b8' }}>|</span>
                                                        <span>Médico: {pat.doctor || 'NÃO INFORMADO'}</span>
                                                    </div>
                                                    {resolvedObs && (
                                                        <div className="lab-patient-obs">
                                                            <strong>Observação:</strong> {resolvedObs}
                                                        </div>
                                                    )}
                                                </div>
                                                <table className="lab-patient-exams">
                                                    <tbody>
                                                        {deduplicatedExams.map((ex, eIdx) => (
                                                            <tr key={ex.attendance_exam_id || eIdx}>
                                                                <td className="col-ex-main">
                                                                    <div style={{ display: 'grid', gridTemplateColumns: '72px minmax(0, 1fr)', columnGap: '12px', alignItems: 'start' }}>
                                                                        <div style={{ fontWeight: 'bold', whiteSpace: 'nowrap' }}>{ex.code}</div>
                                                                        <div style={{ minWidth: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                                                                            <div style={{ fontWeight: 600, marginBottom: '4px' }}>{ex.name}</div>
                                                                            <div>
                                                                                {ex.parameters && ex.parameters.length > 0 ? (
                                                                                    ex.parameters.map((p, pIdx) => (
                                                                                        <div key={pIdx} className="param-row">
                                                                                            <span className="param-name">{p.name || ':'}</span>
                                                                                            <div className="param-line"></div>
                                                                                        </div>
                                                                                    ))
                                                                                ) : (
                                                                                    <div className="param-row">
                                                                                        <span className="param-name">:</span>
                                                                                        <div className="param-line"></div>
                                                                                    </div>
                                                                                )}
                                                                            </div>
                                                                        </div>
                                                                    </div>
                                                                </td>
                                                                <td className="col-ex-hist1">
                                                                    {ex.parameters && ex.parameters.length > 0 ? (
                                                                        ex.parameters.map((p, pIdx) => (
                                                                            <div key={pIdx} className="hist-row-container">
                                                                                {renderHistoryItem(p.history, 0)}
                                                                            </div>
                                                                        ))
                                                                    ) : (
                                                                        <div className="hist-row-container">
                                                                            {renderHistoryItem(ex.history, 0)}
                                                                        </div>
                                                                    )}
                                                                </td>
                                                                <td className="col-ex-hist2">
                                                                    {ex.parameters && ex.parameters.length > 0 ? (
                                                                        ex.parameters.map((p, pIdx) => (
                                                                            <div key={pIdx} className="hist-row-container">
                                                                                {renderHistoryItem(p.history, 1)}
                                                                            </div>
                                                                        ))
                                                                    ) : (
                                                                        <div className="hist-row-container">
                                                                            {renderHistoryItem(ex.history, 1)}
                                                                        </div>
                                                                    )}
                                                                </td>
                                                            </tr>
                                                        ))}
                                                    </tbody>
                                                </table>
                                            </div>
                                        );
                                    });
                                })()}
                            </div>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
};

export default LaboratorioMapas;
