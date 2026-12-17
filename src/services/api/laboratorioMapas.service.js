import { supabase } from '../../lib/supabase';

const CHUNK_SIZE = 100;

function chunkArray(items, size = CHUNK_SIZE) {
    const result = [];
    for (let i = 0; i < items.length; i += size) {
        result.push(items.slice(i, i + size));
    }
    return result;
}

class LaboratorioMapasService {
    
    // Lista os lotes gerados para o tenant (preserva colunas legadas e inclui protocolo/snapshot_version)
    async listarLotes(tenantId) {
        try {
            if (!tenantId) throw new Error("Tenant não identificado.");
            
            const { data, error } = await supabase
                .from('lab_map_batches')
                .select('id, tenant_id, status, generated_at, printed_at, reference_date, sector_id, start_patient_code, end_patient_code, start_protocol, end_protocol, snapshot_version, lab_exam_sectors(name)')
                .eq('tenant_id', tenantId)
                .order('generated_at', { ascending: false })
                .limit(50);

            if (error) throw error;
            const batches = data || [];
            
            if (batches.length > 0) {
                const batchIds = batches.map(b => b.id);
                
                // Buscar agregados dos itens com isolamento explícito por tenant sem N+1
                const { data: items, error: itemsErr } = await supabase
                    .from('lab_map_batch_items')
                    .select('batch_id, tenant_id, lab_attendance_exams!inner(attendance_id, tenant_id)')
                    .eq('tenant_id', tenantId)
                    .eq('lab_attendance_exams.tenant_id', tenantId)
                    .in('batch_id', batchIds);
                    
                if (!itemsErr && items) {
                    const countsByBatch = {};
                    for (const item of items) {
                        if (!countsByBatch[item.batch_id]) {
                            countsByBatch[item.batch_id] = { exams: 0, attendancesSet: new Set() };
                        }
                        countsByBatch[item.batch_id].exams++;
                        if (item.lab_attendance_exams?.attendance_id) {
                            countsByBatch[item.batch_id].attendancesSet.add(item.lab_attendance_exams.attendance_id);
                        }
                    }
                    
                    for (const b of batches) {
                        const cb = countsByBatch[b.id];
                        b.patient_count = cb ? cb.attendancesSet.size : 0;
                        b.exam_count = cb ? cb.exams : 0;
                        b.sector_name = b.lab_exam_sectors?.name || 'Setor';
                    }
                } else {
                    for (const b of batches) {
                        b.patient_count = 0;
                        b.exam_count = 0;
                        b.sector_name = b.lab_exam_sectors?.name || 'Setor';
                    }
                }
            }

            return batches;
        } catch (error) {
            console.error('[LaboratorioMapasService] Erro ao listar lotes:', error);
            throw error;
        }
    }

    // Busca observações de atendimentos indexadas exclusivamente por attendance_id (para snapshots legados v1.0)
    async buscarObservacoesPorAtendimentos(tenantId, attendanceIds = []) {
        try {
            if (!tenantId || !Array.isArray(attendanceIds)) return {};
            const uniqueIds = [...new Set(attendanceIds.filter(Boolean))];
            if (uniqueIds.length === 0) return {};

            const byAttendanceId = {};
            for (const chunk of chunkArray(uniqueIds)) {
                const { data, error } = await supabase
                    .from('lab_attendances')
                    .select('id, observations')
                    .eq('tenant_id', tenantId)
                    .in('id', chunk);

                if (error) throw error;
                if (data) {
                    for (const row of data) {
                        const obs = typeof row.observations === 'string' ? row.observations.trim() : '';
                        if (row.id) {
                            byAttendanceId[row.id] = obs;
                        }
                    }
                }
            }

            return byAttendanceId;
        } catch (error) {
            console.error('[LaboratorioMapasService] Erro ao buscar observações por attendance_id:', error);
            return {};
        }
    }

    // Resolve o contexto exato de atendimentos a partir dos UUIDs de lab_attendance_exams (em memória, sem aproximações)
    async resolverContextoAtendimentosPorExames(tenantId, attendanceExamIds = []) {
        if (!tenantId) throw new Error("Tenant não identificado.");
        const uniqueExamIds = [...new Set((attendanceExamIds || []).filter(Boolean))];
        if (uniqueExamIds.length === 0) {
            return { examToAttendanceId: {}, attendancesById: {} };
        }

        const examToAttendanceId = {};
        for (const chunk of chunkArray(uniqueExamIds)) {
            const { data: examRows, error: examErr } = await supabase
                .from('lab_attendance_exams')
                .select('id, attendance_id')
                .eq('tenant_id', tenantId)
                .in('id', chunk);

            if (examErr) throw examErr;
            for (const row of (examRows || [])) {
                if (row?.id && row?.attendance_id) {
                    examToAttendanceId[row.id] = row.attendance_id;
                }
            }
        }

        const uniqueAttendanceIds = [...new Set(Object.values(examToAttendanceId).filter(Boolean))];
        const attendancesById = {};

        for (const chunk of chunkArray(uniqueAttendanceIds)) {
            const { data: attRows, error: attErr } = await supabase
                .from('lab_attendances')
                .select('id, patient_id, protocol_number, attendance_date, attendance_origin, requesting_doctor, observations, created_at')
                .eq('tenant_id', tenantId)
                .in('id', chunk);

            if (attErr) throw attErr;
            for (const att of (attRows || [])) {
                if (att?.id) {
                    attendancesById[att.id] = att;
                }
            }
        }

        return { examToAttendanceId, attendancesById };
    }

    // Busca os nomes atuais (full_name) em lab_patients em lote pelos patient_ids do snapshot
    async buscarNomesPacientesPorIds(tenantId, patientIds = []) {
        try {
            if (!tenantId || !Array.isArray(patientIds)) return {};
            const uniqueIds = [...new Set(patientIds.filter(Boolean))];
            if (uniqueIds.length === 0) return {};

            const patientNamesById = {};
            for (const chunk of chunkArray(uniqueIds)) {
                const { data, error } = await supabase
                    .from('lab_patients')
                    .select('id, full_name')
                    .eq('tenant_id', tenantId)
                    .in('id', chunk);

                if (error || !data) continue;

                for (const row of data) {
                    const fullName = typeof row.full_name === 'string' ? row.full_name.trim() : '';
                    if (row.id && fullName) {
                        patientNamesById[row.id] = fullName;
                    }
                }
            }
            return patientNamesById;
        } catch (error) {
            console.error('[LaboratorioMapasService] Erro ao buscar nomes atuais dos pacientes:', error);
            return {};
        }
    }

    // Busca detalhes completos de um lote sem mutar o document_snapshot original armazenado
    async buscarDetalhesLote(tenantId, loteId) {
        try {
            if (!tenantId || !loteId) return null;
            const { data, error } = await supabase
                .from('lab_map_batches')
                .select('id, tenant_id, status, reference_date, start_patient_code, end_patient_code, start_protocol, end_protocol, snapshot_version, document_snapshot')
                .eq('tenant_id', tenantId)
                .eq('id', loteId)
                .single();
            if (error) throw error;
            return data;
        } catch (error) {
            console.error('[LaboratorioMapasService] Erro ao buscar detalhes do lote:', error);
            throw error;
        }
    }

    // Carrega totalizadores usando count no banco com isolamento obrigatório por tenant
    async carregarEstatisticas(tenantId) {
        try {
            if (!tenantId) return { pendentes: 0, impressos: 0, pacientes: 0, exames: 0 };
            
            const [pendentesReq, impressosReq, pacientesReq, examesReq] = await Promise.all([
                supabase.from('lab_map_batches').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('status', 'PENDING'),
                supabase.from('lab_map_batches').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('status', 'PRINTED'),
                supabase.from('lab_attendances').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantId),
                supabase.from('lab_map_batch_items').select('*', { count: 'exact', head: true }).eq('tenant_id', tenantId)
            ]);
            
            return {
                pendentes: pendentesReq.count || 0,
                impressos: impressosReq.count || 0,
                pacientes: pacientesReq.count || 0,
                exames: examesReq.count || 0
            };
        } catch (error) {
            console.error('[LaboratorioMapasService] Erro ao carregar estatísticas:', error);
            return { pendentes: 0, impressos: 0, pacientes: 0, exames: 0 };
        }
    }

    // Chama a nova RPC de geração do lote coletivo por protocolo (com ou sem faixa)
    async gerarLotePorProtocolo({ tenantId, referenceDate, sectorId, startProtocol = null, endProtocol = null }) {
        try {
            if (!tenantId) throw new Error("Tenant não identificado.");

            const { data, error } = await supabase.rpc('rpc_lab_generate_map_batch_by_protocol', {
                p_tenant_id: tenantId,
                p_reference_date: referenceDate,
                p_sector_id: sectorId,
                p_start_protocol: startProtocol ?? null,
                p_end_protocol: endProtocol ?? null
            });

            if (error) throw error;
            return data;
        } catch (error) {
            console.error('[LaboratorioMapasService] Erro ao gerar lote por protocolo:', error);
            throw error;
        }
    }

    // Mapa retroativo: somente leitura, sem criar ou alterar lotes operacionais.
    async gerarMapaParaArquivo({ tenantId, referenceDate, sectorId, startProtocol, endProtocol }) {
        if (!tenantId || !referenceDate || !sectorId || !startProtocol || !endProtocol) {
            throw new Error("Informe tenant, data, setor e a faixa de protocolos.");
        }
        const { data, error } = await supabase.rpc('rpc_lab_preview_released_map_archive', {
            p_tenant_id: tenantId,
            p_reference_date: referenceDate,
            p_sector_id: sectorId,
            p_start_protocol: startProtocol,
            p_end_protocol: endProtocol
        });
        if (error) throw error;
        return data;
    }

    // Chama a RPC para marcar como impresso
    async marcarLoteComoImpresso({ tenantId, batchId }) {
        try {
            if (!tenantId || !batchId) throw new Error("Parâmetros inválidos para impressão.");

            const { data, error } = await supabase.rpc('rpc_lab_mark_map_batch_printed', {
                p_tenant_id: tenantId,
                p_batch_id: batchId
            });

            if (error) throw error;
            return data;
        } catch (error) {
            console.error('[LaboratorioMapasService] Erro ao marcar lote como impresso:', error);
            throw error;
        }
    }

    // Chama a RPC para cancelar lote
    async cancelarLote({ tenantId, batchId }) {
        try {
            if (!tenantId || !batchId) throw new Error("Parâmetros inválidos para cancelamento.");

            const { data, error } = await supabase.rpc('rpc_lab_cancel_map_batch', {
                p_tenant_id: tenantId,
                p_batch_id: batchId
            });

            if (error) throw error;
            return data;
        } catch (error) {
            console.error('[LaboratorioMapasService] Erro ao cancelar lote:', error);
            throw error;
        }
    }
}

export const laboratorioMapasService = new LaboratorioMapasService();
