import React, { useState, useEffect, useRef } from 'react';
import { Search, UserPlus, Activity, Loader2, AlertCircle, CheckCircle2, Edit2, Printer, RotateCcw } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { gerarEImprimirProtocolo, formatProtocolDisplay } from '../../utils/laboratorioHelpers';
import { laboratorioAtendimentoService } from '../../services/api/laboratorioAtendimento.service';
import { laboratorioPacientesService } from '../../services/api/laboratorioPacientes.service';
import { laboratorioRecoletasService } from '../../services/api/laboratorioRecoletas.service';
import { useAuth } from '../../context/AuthContext';
import LaboratorioOperacionalModal from '../../components/laboratorio/LaboratorioOperacionalModal';
import PacienteFormModal from '../../components/laboratorio/PacienteFormModal';
import GerenciarRecoletas, { isRecoletaManagementEnabled } from '../../components/laboratorio/GerenciarRecoletas';
import './LaboratorioAtendimento.css';

const calculateAge = (birthDateStr) => {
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
};

const formatCpf = (cpf) => {
    if (!cpf) return '---';
    const num = cpf.replace(/\D/g, '');
    if (num.length !== 11) return cpf;
    return num.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
};

const ReprintAttendanceButton = ({ paciente }) => {
    const [hasAttendance, setHasAttendance] = useState(false);
    const [loading, setLoading] = useState(true);
    const [isPrinting, setIsPrinting] = useState(false);

    useEffect(() => {
        let isMounted = true;
        const check = async () => {
             const { data } = await supabase
                 .from('lab_attendances')
                 .select('id')
                 .eq('patient_id', paciente.id)
                 .limit(1);
             if (isMounted) {
                 setHasAttendance(data && data.length > 0);
                 setLoading(false);
             }
        };
        check();
        return () => { isMounted = false; };
    }, [paciente.id]);

    if (loading || !hasAttendance) return null;

    const handleReprint = async (e) => {
        e.stopPropagation();
        if (isPrinting) return;
        setIsPrinting(true);
        try {
            const { data: attendanceData } = await supabase
                .from('lab_attendances')
                .select('*')
                .eq('patient_id', paciente.id)
                .order('created_at', { ascending: false })
                .limit(1)
                .single();
                
            if (!attendanceData) return;
            
            const { data: examesData } = await supabase
                .from('lab_attendance_exams')
                .select(`
                    id,
                    lab_exams (
                        id,
                        name,
                        code
                    )
                `)
                .eq('attendance_id', attendanceData.id);
                
            const examesSolicitados = examesData ? examesData.map(e => e.lab_exams).filter(Boolean) : [];
            
            await gerarEImprimirProtocolo(paciente, attendanceData, examesSolicitados);
        } catch (error) {
            console.error('Erro ao reimprimir protocolo:', error);
        } finally {
            setIsPrinting(false);
        }
    };

    return (
        <button
            className="lab-btn"
            style={{ 
                justifyContent: 'center', 
                backgroundColor: 'transparent', 
                border: '1px solid #cbd5e1', 
                color: '#64748b', 
                display: 'flex', 
                alignItems: 'center',
                width: '36px',
                height: '36px',
                padding: '0',
                borderRadius: '6px',
                transition: 'all 0.2s',
                boxShadow: 'none'
            }}
            data-tooltip="Reimprimir ficha de atendimento"
            disabled={isPrinting}
            onMouseEnter={e => { e.currentTarget.style.backgroundColor = '#f8fafc'; e.currentTarget.style.color = '#334155'; }}
            onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.color = '#64748b'; }}
            onClick={handleReprint}
        >
            {isPrinting ? <Loader2 size={16} className="spin" /> : <Printer size={16} />}
        </button>
    );
};

const LaboratorioAtendimento = () => {
    const { tenantLink, isSuperAdmin, loading: authLoading } = useAuth();
    const role = isSuperAdmin ? 'SUPERADMIN' : (tenantLink?.role || 'VISUALIZADOR');
    const normalizedRole = isSuperAdmin
        ? 'SUPERADMIN'
        : String(tenantLink?.role || tenantLink?.profile || 'VISUALIZADOR').trim().toUpperCase();
    const activeTenantId = tenantLink?.tenant_id || null;
    const recoletaFeatureEnabled = isRecoletaManagementEnabled();
    const [activeSection, setActiveSection] = useState('ATENDIMENTO');
    const [recoletaNotice, setRecoletaNotice] = useState(null);
    const [recoletaPatientFilter, setRecoletaPatientFilter] = useState(null);
    const recoletaRequestRef = useRef(0);
    const recoletaScope = `${activeTenantId || ''}:${normalizedRole}:${Boolean(authLoading)}:${recoletaFeatureEnabled}`;
    const recoletaScopeRef = useRef(recoletaScope);
    recoletaScopeRef.current = recoletaScope;

    useEffect(() => {
        setRecoletaNotice(null);
        setRecoletaPatientFilter(null);
        return () => { recoletaRequestRef.current += 1; };
    }, [recoletaScope]);

    const clearRecoletaNotice = () => {
        recoletaRequestRef.current += 1;
        setRecoletaNotice(null);
    };

    // --- ESTADOS DE BUSCA E LISTAGEM ---
    const [searchTerm, setSearchTerm] = useState('');
    const [pacientesResult, setPacientesResult] = useState([]);
    const [isSearchingPatient, setIsSearchingPatient] = useState(false);
    const [hasSearchedPatient, setHasSearchedPatient] = useState(false);
    const [searchError, setSearchError] = useState(null);
    const [recentPatients, setRecentPatients] = useState([]);
    const [isLoadingRecent, setIsLoadingRecent] = useState(false);

    // --- ESTADOS DO MODAL OPERACIONAL ---
    const [isOperacionalModalOpen, setIsOperacionalModalOpen] = useState(false);
    const [selectedPatientForModal, setSelectedPatientForModal] = useState(null);

    const [successMessage, setSuccessMessage] = useState(null);
    const [successProtocol, setSuccessProtocol] = useState(null);

    // --- ESTADOS DO MODAL DE EDIÇÃO DE PACIENTE (LISTA) ---
    const [isPacienteEditModalOpen, setIsPacienteEditModalOpen] = useState(false);
    const [editingPatientId, setEditingPatientId] = useState(null);

    const searchRef = useRef(null);
    const typingTimeoutRef = useRef(null);
    const successTimeoutRef = useRef(null);
    const latestSearchTermRef = useRef('');

    useEffect(() => {
        carregarPacientesRecentes();
        if (searchRef.current) {
            searchRef.current.focus();
        }
        return () => {
            if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
            if (successTimeoutRef.current) clearTimeout(successTimeoutRef.current);
        };
    }, []);

    const carregarPacientesRecentes = async () => {
        try {
            setIsLoadingRecent(true);
            const pacientes = await laboratorioAtendimentoService.buscarPacientesCadastradosHoje();
            setRecentPatients(Array.isArray(pacientes) ? pacientes : []);
        } catch (error) {
            console.error('Erro ao buscar pacientes cadastrados hoje:', error);
            setRecentPatients([]);
        } finally {
            setIsLoadingRecent(false);
        }
    };

    const runSearch = async (termoLimpo) => {
        if (!termoLimpo || termoLimpo.length < 3) return;

        setIsSearchingPatient(true);
        setSearchError(null);
        setSuccessMessage(null);
        setSuccessProtocol(null);
        setHasSearchedPatient(false);
        try {
            const resultado = await laboratorioPacientesService.buscarPacientes({
                termo: termoLimpo,
                status: 'Ativos',
                porPagina: 15
            });
            // Prevenir sobreposição de requisições antigas
            if (latestSearchTermRef.current === termoLimpo) {
                setPacientesResult(resultado.pacientes || []);
                setHasSearchedPatient(true);
            }
        } catch (error) {
            console.error(error);
            if (latestSearchTermRef.current === termoLimpo) {
                setPacientesResult([]);
                setSearchError('Não foi possível consultar os pacientes. Tente novamente.');
                setHasSearchedPatient(false);
            }
        } finally {
            if (latestSearchTermRef.current === termoLimpo) {
                setIsSearchingPatient(false);
            }
        }
    };

    const handleSearchTermChange = (e) => {
        const newValue = e.target.value;
        clearRecoletaNotice();
        setSearchTerm(newValue);
        setSuccessMessage(null);
        setSuccessProtocol(null);
        
        if (typingTimeoutRef.current) {
            clearTimeout(typingTimeoutRef.current);
        }

        const termoLimpo = newValue.trim();
        latestSearchTermRef.current = termoLimpo;

        if (termoLimpo.length === 0) {
            setHasSearchedPatient(false);
            setSearchError(null);
            setPacientesResult([]);
            setIsSearchingPatient(false);
            return;
        }

        if (termoLimpo.length >= 3) {
            // Iniciar busca automática com debounce de 400ms
            typingTimeoutRef.current = setTimeout(() => {
                runSearch(termoLimpo);
            }, 400);
        } else {
            setHasSearchedPatient(false);
            setSearchError(null);
            setPacientesResult([]);
            setIsSearchingPatient(false);
        }
    };

    const handleOpenModalForNewPatient = () => {
        clearRecoletaNotice();
        setSelectedPatientForModal(null);
        setSuccessMessage(null);
        setSuccessProtocol(null);
        setIsOperacionalModalOpen(true);
    };

    const openPatientAttendance = (paciente) => {
        clearRecoletaNotice();
        if (paciente.is_active === false) {
            setSearchError('Este paciente está inativo e não pode receber novo atendimento.');
            return;
        }
        setSelectedPatientForModal(paciente);
        setSuccessMessage(null);
        setSuccessProtocol(null);
        setIsOperacionalModalOpen(true);
    };

    const handleSelectPatientForModal = async (paciente) => {
        if (!recoletaFeatureEnabled || paciente.is_active === false) {
            openPatientAttendance(paciente);
            return;
        }
        if (authLoading || !activeTenantId || !paciente.id) {
            setSearchError('Não foi possível identificar o contexto do paciente. Atualize a tela.');
            return;
        }
        const requestId = ++recoletaRequestRef.current;
        const scope = recoletaScope;
        const isCurrent = () => requestId === recoletaRequestRef.current && recoletaScopeRef.current === scope;
        setSearchError(null);
        setSuccessMessage(null);
        setSuccessProtocol(null);
        setRecoletaNotice({ patientId: paciente.id, scope, state: 'loading' });
        try {
            const data = await laboratorioRecoletasService.listarRecoletas({
                p_tenant_id: activeTenantId,
                p_status: 'PENDENTE',
                p_patient_id: paciente.id,
                p_attendance_exam_id: null,
                p_offset: 0,
                p_limit: 1
            });
            if (!isCurrent()) return;
            if (!Array.isArray(data?.items) || data.items.length > 1 ||
                data.items.some(item => item?.patient_id !== paciente.id || item?.status !== 'PENDENTE')) {
                throw new Error('Retorno inesperado da consulta de recoletas.');
            }
            if (data.items.length === 0) {
                openPatientAttendance(paciente);
            } else {
                setRecoletaNotice({ patientId: paciente.id, scope, state: 'pending' });
            }
        } catch {
            if (isCurrent()) {
                setRecoletaNotice({ patientId: paciente.id, scope, state: 'error' });
            }
        }
    };

    const openPatientRecoletas = (paciente) => {
        clearRecoletaNotice();
        setRecoletaPatientFilter({ id: paciente.id, name: paciente.name || paciente.full_name || 'Paciente', scope: recoletaScope });
        setActiveSection('RECOLETAS');
    };

    const handleCloseOperacionalModal = () => {
        setIsOperacionalModalOpen(false);
        setSelectedPatientForModal(null);
    };

    const handleModalSuccess = (msg, meta = null) => {
        setIsOperacionalModalOpen(false);
        setSelectedPatientForModal(null);
        setSuccessMessage(msg);
        const formattedProto = meta?.protocolo ? formatProtocolDisplay(meta.protocolo, '') : '';
        setSuccessProtocol(formattedProto || null);
        setSearchTerm('');
        setPacientesResult([]);
        setHasSearchedPatient(false);
        carregarPacientesRecentes();
        if (searchRef.current) searchRef.current.focus();
        
        if (successTimeoutRef.current) clearTimeout(successTimeoutRef.current);
        successTimeoutRef.current = setTimeout(() => {
            setSuccessMessage(null);
            setSuccessProtocol(null);
        }, 7000);
    };

    const handleOpenEditModal = (e, patientId) => {
        e.stopPropagation();
        clearRecoletaNotice();
        setEditingPatientId(patientId);
        setIsPacienteEditModalOpen(true);
    };

    const handlePatientEditSuccess = (msg, updatedPatient) => {
        setIsPacienteEditModalOpen(false);
        setEditingPatientId(null);
        setSuccessMessage(msg);
        setSuccessProtocol(null);
        
        // Atualizar lista sem recarregar ou perder busca
        if (updatedPatient) {
            setRecentPatients(prev => prev.map(p => p.id === updatedPatient.id ? updatedPatient : p));
            setPacientesResult(prev => prev.map(p => p.id === updatedPatient.id ? updatedPatient : p));
        }
        
        if (successTimeoutRef.current) clearTimeout(successTimeoutRef.current);
        successTimeoutRef.current = setTimeout(() => {
            setSuccessMessage(null);
            setSuccessProtocol(null);
        }, 5000);
    };

    const renderPatientList = (patients, title, subTitle, emptyDescription, isSearch) => (
        <div style={{ marginTop: '1rem' }}>
            {patients.length > 0 && (
                <div style={{ marginBottom: '1rem' }}>
                    <h3 style={{ fontSize: '1.2rem', color: '#1e293b', margin: 0, fontWeight: '700' }}>
                        {title}
                    </h3>
                    <p style={{ margin: '0.2rem 0 0 0', fontSize: '0.9rem', color: '#64748b', fontWeight: 400 }}>
                        {subTitle}
                    </p>
                </div>
            )}

            {patients.length === 0 ? (
                <div className="lab-card" style={{ padding: '2rem 1.5rem', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.75rem', background: '#fff' }}>
                    <div style={{ textAlign: 'center' }}>
                        <p style={{ margin: '0 0 0.25rem 0', color: '#0f172a', fontSize: '1.05rem', fontWeight: '600' }}>
                            {isSearch ? 'Nenhum paciente encontrado' : 'Nenhum paciente cadastrado'}
                        </p>
                        <p style={{ margin: '0', color: '#64748b', fontSize: '0.9rem' }}>
                            {emptyDescription}
                        </p>
                    </div>
                    {role !== 'VISUALIZADOR' && (
                        <button className="lab-btn lab-btn-primary" onClick={handleOpenModalForNewPatient} style={{ marginTop: '0.5rem', padding: '0.6rem 1rem' }}>
                            <UserPlus size={16} /> Cadastrar Novo Paciente
                        </button>
                    )}
                </div>
            ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                    {patients.map((paciente) => (
                        <div key={paciente.id} className="lab-card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1rem 1.25rem', border: '1px solid #e2e8f0', borderLeft: '3px solid #3b82f6', boxShadow: '0 1px 3px rgba(0,0,0,0.05)', opacity: paciente.is_active === false ? 0.65 : 1 }}>
                            <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.35rem', flexWrap: 'wrap' }}>
                                    <strong style={{ fontSize: '1.1rem', color: '#0f172a' }}>
                                        {paciente.name || paciente.full_name || '---'}
                                    </strong>
                                    <span style={{ 
                                        backgroundColor: '#eff6ff', 
                                        color: '#1d4ed8', 
                                        padding: '2px 8px', 
                                        borderRadius: '4px', 
                                        fontSize: '0.8rem', 
                                        fontWeight: 600, 
                                        border: '1px solid #bfdbfe' 
                                    }}>
                                        {paciente.code ? `Cód. ${paciente.code}` : 'Código não informado'}
                                    </span>
                                    {paciente.is_active === false && (
                                        <span className="lab-badge lab-badge-gray" style={{ fontSize: '0.7rem', padding: '2px 8px' }}>Inativo</span>
                                    )}
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', fontSize: '0.9rem', color: '#64748b' }}>
                                    <span>Idade: <strong style={{ color: '#334155', fontWeight: 500 }}>{paciente.birth_date ? calculateAge(paciente.birth_date) : '---'}</strong></span>
                                    <span>Sexo: <strong style={{ color: '#334155', fontWeight: 500 }}>{paciente.gender || paciente.sex || '---'}</strong></span>
                                    <span>CPF: <strong style={{ color: '#334155', fontWeight: 500 }}>{formatCpf(paciente.cpf)}</strong></span>
                                </div>
                                {recoletaFeatureEnabled && recoletaNotice?.patientId === paciente.id && recoletaNotice.scope === recoletaScope && (
                                    <div role="status" style={{ marginTop: '0.75rem', padding: '0.65rem 0.8rem', border: '1px solid #fde68a', borderRadius: '6px', background: '#fffbeb', color: '#92400e', fontSize: '0.88rem' }}>
                                        {recoletaNotice.state === 'loading' ? (
                                            <span>Verificando recoletas pendentes...</span>
                                        ) : (
                                            <>
                                                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                                                    <AlertCircle size={17} />
                                                    <strong>{recoletaNotice.state === 'pending' ? 'Paciente com recoleta pendente' : 'Não foi possível verificar as recoletas'}</strong>
                                                </div>
                                                <p style={{ margin: '0.35rem 0 0.65rem' }}>
                                                    {recoletaNotice.state === 'pending'
                                                        ? 'Se o paciente retornou para nova coleta, utilize o protocolo existente na aba Recoletas. Abra um novo atendimento somente se necessário.'
                                                        : 'Tente consultar novamente antes de abrir um novo atendimento.'}
                                                </p>
                                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                                                    {recoletaNotice.state === 'pending' ? (
                                                        <button type="button" className="lab-btn lab-btn-primary" onClick={() => openPatientRecoletas(paciente)}><RotateCcw size={15} /> Ver recoletas</button>
                                                    ) : (
                                                        <button type="button" className="lab-btn lab-btn-primary" onClick={() => handleSelectPatientForModal(paciente)}>Tentar novamente</button>
                                                    )}
                                                    <button type="button" className="lab-btn" onClick={() => openPatientAttendance(paciente)}>{role === 'VISUALIZADOR' ? 'Continuar visualização' : 'Continuar atendimento'}</button>
                                                    <button type="button" className="lab-btn" onClick={clearRecoletaNotice}>Fechar aviso</button>
                                                </div>
                                            </>
                                        )}
                                    </div>
                                )}
                            </div>
                            <div style={{ marginLeft: '1rem', flexShrink: 0, display: 'flex', gap: '0.5rem', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center' }}>
                                {role !== 'VISUALIZADOR' && (
                                    <button
                                        className="lab-btn"
                                        style={{ 
                                            justifyContent: 'center', 
                                            backgroundColor: 'transparent', 
                                            border: '1px solid #cbd5e1', 
                                            color: '#64748b', 
                                            display: 'flex', 
                                            alignItems: 'center',
                                            width: '36px',
                                            height: '36px',
                                            padding: '0',
                                            borderRadius: '6px',
                                            transition: 'all 0.2s',
                                            boxShadow: 'none'
                                        }}
                                        data-tooltip="Editar cadastro"
                                        aria-label="Editar cadastro"
                                        onMouseEnter={e => { e.currentTarget.style.backgroundColor = '#f8fafc'; e.currentTarget.style.color = '#334155'; }}
                                        onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; e.currentTarget.style.color = '#64748b'; }}
                                        onClick={(e) => handleOpenEditModal(e, paciente.id)}
                                    >
                                        <Edit2 size={16} />
                                    </button>
                                )}
                                <ReprintAttendanceButton paciente={paciente} />
                                <button
                                    className="lab-btn lab-btn-primary"
                                    style={{ whiteSpace: 'nowrap', minWidth: '110px', justifyContent: 'center', height: '36px', padding: '0 1rem' }}
                                    disabled={paciente.is_active === false || (recoletaFeatureEnabled && (authLoading || (recoletaNotice?.scope === recoletaScope && recoletaNotice?.patientId === paciente.id && recoletaNotice?.state === 'loading')))}
                                    onClick={() => handleSelectPatientForModal(paciente)}
                                >
                                    <Activity size={16} /> {role === 'VISUALIZADOR' ? 'Visualizar' : 'Atender'}
                                </button>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );

    const isRecoletasView = recoletaFeatureEnabled && activeSection === 'RECOLETAS';

    return (
        <div className="lab-atend-container" style={{ margin: '0 auto', padding: '2rem 32px', width: '100%', maxWidth: 'none' }}>
            <header className="lab-atend-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: recoletaFeatureEnabled ? '1rem' : '1.5rem', borderBottom: '1px solid #e2e8f0', paddingBottom: '1rem' }}>
                <div>
                    <h1 className="lab-title">Atendimento / Coleta</h1>
                    <p className="lab-subtitle">
                        {isRecoletasView
                            ? 'Acompanhamento e gestão das solicitações de recoleta de exames'
                            : 'Busque ou cadastre um paciente para iniciar'}
                    </p>
                </div>
                <div className="lab-header-actions">
                    {!isRecoletasView && role !== 'VISUALIZADOR' && (
                        <button className="lab-btn lab-btn-primary" onClick={handleOpenModalForNewPatient}>
                            <UserPlus size={16} /> Novo Paciente
                        </button>
                    )}
                </div>
            </header>

            {recoletaFeatureEnabled && (
                <div
                    role="tablist"
                    aria-label="Seções de Atendimento e Recoletas"
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.5rem',
                        marginBottom: '1.25rem',
                        borderBottom: '1px solid #e2e8f0'
                    }}
                >
                    <button
                        type="button"
                        role="tab"
                        aria-selected={!isRecoletasView}
                        onClick={() => {
                            clearRecoletaNotice();
                            setRecoletaPatientFilter(null);
                            setActiveSection('ATENDIMENTO');
                            setTimeout(() => {
                                if (searchRef.current) searchRef.current.focus();
                            }, 20);
                        }}
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.45rem',
                            padding: '0.65rem 1.1rem',
                            border: 'none',
                            borderBottom: !isRecoletasView ? '2px solid #2563eb' : '2px solid transparent',
                            background: 'transparent',
                            color: !isRecoletasView ? '#1d4ed8' : '#64748b',
                            fontWeight: !isRecoletasView ? 700 : 600,
                            fontSize: '0.93rem',
                            cursor: 'pointer',
                            marginBottom: '-1px',
                            transition: 'all 0.15s ease'
                        }}
                    >
                        <Activity size={16} />
                        Atendimento
                    </button>

                    <button
                        type="button"
                        role="tab"
                        aria-selected={isRecoletasView}
                        onClick={() => {
                            clearRecoletaNotice();
                            setRecoletaPatientFilter(null);
                            setActiveSection('RECOLETAS');
                        }}
                        style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.45rem',
                            padding: '0.65rem 1.1rem',
                            border: 'none',
                            borderBottom: isRecoletasView ? '2px solid #2563eb' : '2px solid transparent',
                            background: 'transparent',
                            color: isRecoletasView ? '#1d4ed8' : '#64748b',
                            fontWeight: isRecoletasView ? 700 : 600,
                            fontSize: '0.93rem',
                            cursor: 'pointer',
                            marginBottom: '-1px',
                            transition: 'all 0.15s ease'
                        }}
                    >
                        <RotateCcw size={16} />
                        Recoletas
                    </button>
                </div>
            )}

            {isRecoletasView ? (
                <>
                    {recoletaPatientFilter?.scope === recoletaScope && (
                        <div className="lab-card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', padding: '0.75rem 1rem', marginBottom: '1rem', flexWrap: 'wrap' }}>
                            <span>Recoletas de <strong>{recoletaPatientFilter.name}</strong></span>
                            <button type="button" className="lab-btn" onClick={() => setRecoletaPatientFilter(null)}>Ver todos os pacientes</button>
                        </div>
                    )}
                    <GerenciarRecoletas
                        key={`${recoletaScope}:${recoletaPatientFilter?.scope === recoletaScope ? recoletaPatientFilter.id : 'TODOS'}`}
                        tenantId={activeTenantId}
                        patientId={recoletaPatientFilter?.scope === recoletaScope ? recoletaPatientFilter.id : null}
                        userRole={normalizedRole}
                        isSuperAdmin={Boolean(isSuperAdmin)}
                        authLoading={Boolean(authLoading)}
                    />
                </>
            ) : (
                <>
                    <div className="lab-filters-card" style={{ boxShadow: '0 1px 3px rgba(0, 0, 0, 0.05)', marginBottom: '1.5rem' }}>
                        <div className="lab-filter-group" style={{ margin: 0 }}>
                            <label style={{ fontSize: '1rem', fontWeight: 600, color: '#1e293b', marginBottom: '0.5rem' }}>Localizar Paciente</label>
                            <div style={{ position: 'relative', width: '100%' }}>
                                <Search size={18} className="lab-search-icon" style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#64748b' }} />
                                <input 
                                    ref={searchRef}
                                    type="text" 
                                    placeholder="Digite o nome, código, CNS ou CPF..." 
                                    value={searchTerm}
                                    onChange={handleSearchTermChange}
                                    onKeyDown={(e) => {
                                        if (e.key === 'Enter') {
                                            e.preventDefault();
                                            // Enter não faz mais a busca manual, apenas previne submissões indevidas
                                        }
                                    }}
                                    style={{ width: '100%', padding: '0.85rem 2.5rem 0.85rem 2.5rem', fontSize: '1.05rem', border: '1px solid #cbd5e1', borderRadius: '6px', outline: 'none' }}
                                />
                                {isSearchingPatient && (
                                    <div style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#3b82f6', fontSize: '0.85rem', fontWeight: 500 }}>
                                        <span>Buscando...</span>
                                        <Loader2 size={16} className="spin" />
                                    </div>
                                )}
                            </div>
                        </div>

                        {searchError && (
                            <div style={{ marginTop: '1rem', padding: '1rem', background: '#fef2f2', border: '1px dashed #ef4444', borderRadius: '8px', textAlign: 'center', color: '#b91c1c', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}>
                                <AlertCircle size={18} /> {searchError}
                            </div>
                        )}
                        
                        {successMessage && (
                            <div style={{ marginTop: '1rem', padding: '1rem', background: '#ecfdf5', border: '1px dashed #10b981', borderRadius: '8px', textAlign: 'center', color: '#047857', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                                <CheckCircle2 size={18} />
                                {successProtocol ? (
                                    <>
                                        <span style={{ fontWeight: 500 }}>Atendimento salvo com sucesso.</span>
                                        <span style={{
                                            backgroundColor: '#047857',
                                            color: '#ffffff',
                                            padding: '0.2rem 0.65rem',
                                            borderRadius: '6px',
                                            fontWeight: 700,
                                            fontSize: '0.95rem',
                                            letterSpacing: '0.02em'
                                        }}>
                                            PROTOCOLO: {successProtocol}
                                        </span>
                                    </>
                                ) : (
                                    <span>{successMessage}</span>
                                )}
                            </div>
                        )}
                    </div>

                    <div>
                        {!searchTerm.trim() && !hasSearchedPatient ? (
                            isLoadingRecent ? (
                                <div style={{ display: 'flex', justifyContent: 'center', padding: '3rem' }}>
                                    <Loader2 className="animate-spin text-primary" size={24} />
                                </div>
                            ) : (
                                renderPatientList(
                                    recentPatients,
                                    `Pacientes cadastrados hoje (${recentPatients.length})`,
                                    "Selecione um paciente para iniciar o atendimento ou cadastre um novo.",
                                    "Nenhum paciente cadastrado hoje.",
                                    false
                                )
                            )
                        ) : hasSearchedPatient && !searchError ? (
                            renderPatientList(
                                pacientesResult,
                                `Pacientes encontrados (${pacientesResult.length})`,
                                "Selecione um paciente para iniciar o atendimento.",
                                "Verifique o nome, código, CPF, RG ou CNS informado.",
                                true
                            )
                        ) : null}
                    </div>
                </>
            )}

            {/* Modal Operacional */}
            {isOperacionalModalOpen && (
                <LaboratorioOperacionalModal
                    isOpen={isOperacionalModalOpen}
                    initialPatient={selectedPatientForModal}
                    onClose={handleCloseOperacionalModal}
                    onSuccess={handleModalSuccess}
                    onPatientUpdated={(updatedPatient) => {
                        setRecentPatients(prev => prev.map(p => p.id === updatedPatient.id ? updatedPatient : p));
                        setPacientesResult(prev => prev.map(p => p.id === updatedPatient.id ? updatedPatient : p));
                    }}
                />
            )}

            {/* Modal de Edição de Paciente (Independente) */}
            {isPacienteEditModalOpen && (
                <PacienteFormModal
                    isOpen={isPacienteEditModalOpen}
                    mode="edit"
                    patientId={editingPatientId}
                    onClose={() => {
                        setIsPacienteEditModalOpen(false);
                        setEditingPatientId(null);
                    }}
                    onSuccess={handlePatientEditSuccess}
                />
            )}
            
            <style>{`
                .fade-in { animation: fadeIn 0.4s ease-out forwards; }
                @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
            `}</style>
        </div>
    );
};

export default LaboratorioAtendimento;
