import React from 'react';

export const applyCpfMask = (val) => {
    let v = val.replace(/\D/g, '');
    if (v.length > 11) v = v.substring(0, 11);
    v = v.replace(/(\d{3})(\d)/, '$1.$2');
    v = v.replace(/(\d{3})(\d)/, '$1.$2');
    v = v.replace(/(\d{3})(\d{1,2})$/, '$1-$2');
    return v;
};

export const applyCnsMask = (val) => val.replace(/\D/g, '').substring(0, 15);

export const applyCepMask = (val) => {
    let v = val.replace(/\D/g, '');
    if (v.length > 8) v = v.substring(0, 8);
    v = v.replace(/^(\d{5})(\d)/, '$1-$2');
    return v;
};

export const applyPhoneMask = (val) => {
    let v = val.replace(/\D/g, '');
    if (v.length > 11) v = v.substring(0, 11);
    if (v.length > 10) {
        return v.replace(/^(\d{2})(\d{5})(\d{4}).*/, '($1) $2-$3');
    } else if (v.length > 6) {
        return v.replace(/^(\d{2})(\d{4})(\d{0,4}).*/, '($1) $2-$3');
    } else if (v.length > 2) {
        return v.replace(/^(\d{2})(\d{0,5})/, '($1) $2');
    } else if (v.length > 0) {
        return v.replace(/^(\d{0,2})/, '($1');
    }
    return v;
};

export const onlyNumbers = (val) => val ? val.replace(/\D/g, '') : null;

export const isValidCpf = (cpf) => {
    const digits = onlyNumbers(cpf) || '';
    if (digits.length !== 11) return false;
    if (/^(\d)\1{10}$/.test(digits)) return false;

    let sum = 0;
    for (let i = 0; i < 9; i++) {
        sum += parseInt(digits[i], 10) * (10 - i);
    }
    let remainder = (sum * 10) % 11;
    if (remainder === 10 || remainder === 11) remainder = 0;
    if (remainder !== parseInt(digits[9], 10)) return false;

    sum = 0;
    for (let i = 0; i < 10; i++) {
        sum += parseInt(digits[i], 10) * (11 - i);
    }
    remainder = (sum * 10) % 11;
    if (remainder === 10 || remainder === 11) remainder = 0;
    return remainder === parseInt(digits[10], 10);
};

export const isValidMobilePhone = (phone) => {
    const digits = onlyNumbers(phone) || '';
    if (digits.length !== 11) return false;
    if (!/^[1-9]{2}9\d{8}$/.test(digits)) return false;
    if (/^(\d)\1+$/.test(digits) || /^(\d)\1{8}$/.test(digits.slice(2))) return false;
    return true;
};

export const isValidLandlineOrContactPhone = (phone) => {
    const digits = onlyNumbers(phone) || '';
    if (digits.length === 10) {
        if (!/^[1-9]{2}[2-9]\d{7}$/.test(digits)) return false;
        if (/^(\d)\1+$/.test(digits) || /^(\d)\1{7}$/.test(digits.slice(2))) return false;
        return true;
    }
    if (digits.length === 11) {
        return isValidMobilePhone(digits);
    }
    return false;
};

export const initialFormData = {
    code: '', full_name: '', birth_date: '', sex: '', cpf: '', rg: '', cns: '',
    phone: '', mobile: '', mother_name: '', father_name: '',
    zip_code: '', street: '', number: '', complement: '', district: '', city: 'Bezerros', state: 'PE',
    notes: '', is_active: true
};

export const validatePacienteForm = (formData, setFormErrors, options = {}) => {
    const {
        requireCpfAndPhone = false,
        cpfUnavailable = false,
        phoneUnavailable = false
    } = options || {};

    const errs = {};
    if (!formData.full_name?.trim()) errs.full_name = 'Informe o nome completo.';
    if (!formData.birth_date) {
        errs.birth_date = 'Informe uma data de nascimento válida.';
    } else {
        const today = new Date();
        const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
        if (formData.birth_date > todayStr) errs.birth_date = 'Não permitir data futura.';
    }
    if (!formData.sex) errs.sex = 'Informe o sexo.';
    
    const plainCpf = onlyNumbers(formData.cpf) || '';
    if (requireCpfAndPhone && !cpfUnavailable) {
        if (!plainCpf) {
            errs.cpf = 'Informe o CPF ou marque "CPF não disponível".';
        } else if (!isValidCpf(plainCpf)) {
            errs.cpf = 'Informe um CPF válido.';
        }
    } else if (plainCpf) {
        if (requireCpfAndPhone ? !isValidCpf(plainCpf) : plainCpf.length !== 11) {
            errs.cpf = 'Informe um CPF válido.';
        }
    }
    
    const plainCns = onlyNumbers(formData.cns);
    if (plainCns && plainCns.length !== 15) errs.cns = 'Informe um CNS válido com 15 dígitos.';

    if (requireCpfAndPhone && !phoneUnavailable) {
        const plainMobile = onlyNumbers(formData.mobile) || '';
        const plainPhone = onlyNumbers(formData.phone) || '';

        if (!plainMobile && !plainPhone) {
            errs.mobile = 'Informe pelo menos um contato telefônico ou marque "Contato telefônico não disponível".';
        } else {
            if (plainMobile && !isValidMobilePhone(plainMobile)) {
                errs.mobile = 'Informe um celular válido com DDD (11 dígitos).';
            }
            if (plainPhone && !isValidLandlineOrContactPhone(plainPhone)) {
                errs.phone = 'Informe um telefone válido com DDD.';
            }
        }
    }

    if (setFormErrors) setFormErrors(errs);
    
    const firstErrorKey = Object.keys(errs)[0];
    if (firstErrorKey) {
        const el = document.getElementsByName(firstErrorKey)[0];
        if (el) el.focus();
    }
    return Object.keys(errs).length === 0;
};

export const handlePacienteChange = (e, setFormData, formErrors, setFormErrors) => {
    const { name, value, type, checked } = e.target;
    let v = type === 'checkbox' ? checked : value;
    
    const upperCaseFields = ['full_name', 'mother_name', 'father_name', 'street', 'complement', 'district', 'city', 'state', 'notes'];

    if (upperCaseFields.includes(name) && typeof v === 'string') {
        v = v.toLocaleUpperCase('pt-BR');
    }

    if (name === 'full_name' || name === 'mother_name' || name === 'father_name') {
        v = v.replace(/\s{2,}/g, ' '); 
    } else if (name === 'cpf') {
        v = applyCpfMask(v);
    } else if (name === 'cns') {
        v = applyCnsMask(v);
    } else if (name === 'phone' || name === 'mobile') {
        v = applyPhoneMask(v);
    } else if (name === 'zip_code') {
        v = applyCepMask(v);
    }
    
    setFormData(prev => ({ ...prev, [name]: v }));
    if (formErrors && formErrors[name] && setFormErrors) {
        setFormErrors(prev => ({ ...prev, [name]: null }));
    }
};

export const normalizePacienteDataForSave = (formData) => {
    const normalizeUppercase = (value) => 
        typeof value === 'string' ? value.trim().toLocaleUpperCase('pt-BR') : value;

    return {
        ...formData,
        full_name: normalizeUppercase(formData.full_name),
        mother_name: normalizeUppercase(formData.mother_name) || null,
        father_name: normalizeUppercase(formData.father_name) || null,
        rg: (typeof formData.rg === 'string') ? formData.rg.trim().replace(/\s{2,}/g, ' ') || null : (formData.rg ? String(formData.rg) : null),
        cpf: onlyNumbers(formData.cpf) || null,
        cns: onlyNumbers(formData.cns) || null,
        phone: onlyNumbers(formData.phone) || null,
        mobile: onlyNumbers(formData.mobile) || null,
        zip_code: onlyNumbers(formData.zip_code) || null,
        street: normalizeUppercase(formData.street) || null,
        number: formData.number?.trim() || null,
        complement: normalizeUppercase(formData.complement) || null,
        district: normalizeUppercase(formData.district) || null,
        city: normalizeUppercase(formData.city) || null,
        state: normalizeUppercase(formData.state) || null,
        notes: normalizeUppercase(formData.notes) || null
    };
};

import { ChevronDown, ChevronRight } from 'lucide-react';

const hasRealDigits = (val) => val && val.replace(/\D/g, '').length > 0;
const hasRealString = (val) => val && val.trim().length > 0;
const hasCustomCity = (val) => val && val.trim().toUpperCase() !== 'BEZERROS' && val.trim().length > 0;
const hasCustomState = (val) => val && val.trim().toUpperCase() !== 'PE' && val.trim().length > 0;

const calculateAge = (birthDateStr) => {
    if (!birthDateStr || typeof birthDateStr !== 'string') return '';
    const match = birthDateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return '';
    
    const year = parseInt(match[1], 10);
    const month = parseInt(match[2], 10);
    const day = parseInt(match[3], 10);
    
    if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) return '';
    
    // Validar se a data civil realmente existe
    const testDate = new Date(year, month - 1, day);
    if (
        testDate.getFullYear() !== year || 
        testDate.getMonth() !== month - 1 || 
        testDate.getDate() !== day
    ) {
        return '';
    }
    
    const today = new Date();
    const currentYear = today.getFullYear();
    const currentMonth = today.getMonth() + 1;
    const currentDay = today.getDate();
    
    // Rejeitar data futura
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

const PacienteForm = ({
    formData,
    formErrors,
    onChange,
    isSaving,
    readOnly = false,
    patientRefs = {},
    requireCpfAndPhone = false,
    cpfUnavailable = false,
    onToggleCpfUnavailable,
    phoneUnavailable = false,
    onTogglePhoneUnavailable
}) => {
    const [predictedCode, setPredictedCode] = React.useState('');
    const [activeTab, setActiveTab] = React.useState(null);

    React.useEffect(() => {
        let isMounted = true;
        if (!formData?.code) {
            import('../../services/api/laboratorioPacientes.service').then(module => {
                module.laboratorioPacientesService.estimarProximoCodigo().then(code => {
                    if (isMounted) setPredictedCode(code);
                });
            });
        }
        return () => { isMounted = false; };
    }, [formData?.code]);

    // Auto-expand tabs with errors and focus first invalid field
    React.useEffect(() => {
        if (formErrors && Object.keys(formErrors).length > 0) {
            const firstErrorKey = Object.keys(formErrors).find(key => Boolean(formErrors[key]));
            if (!firstErrorKey) return;

            if (formErrors.cpf || formErrors.rg || formErrors.cns) {
                setActiveTab('documentos');
            } else if (formErrors.mobile || formErrors.phone || formErrors.zip_code || formErrors.street || formErrors.number || formErrors.complement || formErrors.district || formErrors.city || formErrors.state) {
                setActiveTab('contatoEndereco');
            } else if (formErrors.mother_name || formErrors.father_name) {
                setActiveTab('filiacao');
            } else if (formErrors.notes || formErrors.is_active) {
                setActiveTab('observacoes');
            }

            const timer = setTimeout(() => {
                const el = document.getElementsByName(firstErrorKey)[0];
                if (el && !el.disabled) {
                    el.focus();
                    if (typeof el.scrollIntoView === 'function') {
                        el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }
                }
            }, 60);

            return () => clearTimeout(timer);
        }
    }, [formErrors]);

    if (!formData) return null;

    const toggleTab = (tab) => {
        setActiveTab(prev => prev === tab ? null : tab);
    };

    const contatoEnderecoPreenchido = 
        hasRealDigits(formData.mobile) || 
        hasRealDigits(formData.phone) || 
        hasRealString(formData.zip_code) || 
        hasRealString(formData.street) || 
        hasRealString(formData.number) || 
        hasRealString(formData.complement) || 
        hasRealString(formData.district) || 
        hasCustomCity(formData.city) || 
        hasCustomState(formData.state);

    const readOnlyStyle = { 
        backgroundColor: '#f8fafc', 
        borderColor: 'transparent',
        color: '#475569', 
        pointerEvents: readOnly ? 'none' : 'auto' 
    };

    const ageText = calculateAge(formData.birth_date);

    const renderTab = (id, title, hasData) => {
        const isActive = activeTab === id;
        return (
            <button
                ref={id === 'documentos' ? patientRefs.btnDocumentosRef : null}
                type="button"
                onClick={() => toggleTab(id)}
                style={{
                    flex: '1 1 0',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '0.6rem 1rem',
                    background: isActive ? '#fff' : '#f1f5f9',
                    border: `1px solid ${isActive ? '#3b82f6' : '#e2e8f0'}`,
                    borderRadius: '6px',
                    cursor: 'pointer',
                    userSelect: 'none',
                    transition: 'all 150ms',
                    color: isActive ? '#1d4ed8' : '#64748b',
                    fontWeight: isActive ? 700 : 500,
                    fontSize: '0.9rem',
                    boxShadow: isActive ? '0 1px 3px rgba(59, 130, 246, 0.1)' : 'none',
                    minWidth: '180px',
                    whiteSpace: 'nowrap'
                }}
                onMouseEnter={e => { if (!isActive) { e.currentTarget.style.borderColor = '#cbd5e1'; e.currentTarget.style.background = '#f8fafc'; } }}
                onMouseLeave={e => { if (!isActive) { e.currentTarget.style.borderColor = '#e2e8f0'; e.currentTarget.style.background = '#f1f5f9'; } }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    {title}
                    {hasData && (
                        <span style={{ fontSize: '0.65rem', color: isActive ? '#047857' : '#047857', background: '#d1fae5', padding: '0.1rem 0.3rem', borderRadius: '4px', textTransform: 'uppercase' }}>Preenchido</span>
                    )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', color: isActive ? '#3b82f6' : '#94a3b8' }}>
                    <ChevronDown size={18} style={{ transform: isActive ? 'rotate(180deg)' : 'rotate(0deg)', transition: 'transform 200ms ease' }} />
                </div>
            </button>
        );
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }} className={readOnly ? 'paciente-form-readonly' : ''}>
            
            {/* IDENTIFICAÇÃO (Sempre visível) */}
            <div style={{ border: '1px solid #e2e8f0', borderRadius: '6px', background: '#fff', padding: '0.75rem 1rem' }}>
                <div className="lab-pac-form-grid lab-identificacao-grid" style={{ gap: '0.75rem' }}>
                    {/* 1. CÓDIGO DO PACIENTE */}
                    <div className="lab-pac-form-group">
                        <label className="lab-pac-form-label" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', whiteSpace: 'nowrap' }}>
                            <span>{formData.code ? 'CÓDIGO DO PACIENTE' : 'COD. PACIENTE'}</span>
                            {!formData.code && (
                                <span style={{ fontSize: '0.65rem', padding: '0.1rem 0.3rem', background: '#e2e8f0', color: '#475569', borderRadius: '4px', fontWeight: 700, textTransform: 'uppercase', marginLeft: '0.5rem' }}>
                                    Prov.
                                </span>
                            )}
                        </label>
                        <input 
                            type="text" 
                            className="lab-pac-form-input" 
                            disabled 
                            value={formData.code || predictedCode || 'Calculando...'} 
                            style={!formData.code ? { background: '#f8fafc', color: '#64748b' } : { fontWeight: 'bold' }}
                        />
                    </div>

                    {/* 2. NOME COMPLETO */}
                    <div className="lab-pac-form-group">
                        <label className="lab-pac-form-label">Nome completo *</label>
                        <input type="text" name="full_name" className="lab-pac-form-input" placeholder="Ex: Maria da Silva" value={formData.full_name} onChange={onChange} autoFocus={!readOnly} disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                        {formErrors?.full_name && <span className="lab-pac-form-error">{formErrors.full_name}</span>}
                    </div>

                    {/* 3. SEXO */}
                    <div className="lab-pac-form-group">
                        <label className="lab-pac-form-label">Sexo *</label>
                        <select name="sex" className="lab-pac-form-select" value={formData.sex} onChange={onChange} disabled={isSaving || readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}}>
                            <option value="">Selecione...</option>
                            <option value="FEMININO">Feminino</option>
                            <option value="MASCULINO">Masculino</option>
                        </select>
                        {formErrors?.sex && <span className="lab-pac-form-error">{formErrors.sex}</span>}
                    </div>

                    {/* 4. DATA DE NASCIMENTO */}
                    <div className="lab-pac-form-group">
                        <label className="lab-pac-form-label">Data de nascimento *</label>
                        <input type="date" name="birth_date" className="lab-pac-form-input" value={formData.birth_date} onChange={onChange} max={new Date().toISOString().split('T')[0]} disabled={isSaving || readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                        {formErrors?.birth_date && <span className="lab-pac-form-error">{formErrors.birth_date}</span>}
                    </div>

                    {/* 5. IDADE (INFORMATIVA - BOX PERMANENTE) */}
                    <div className="lab-pac-form-group lab-pac-form-group-age">
                        <label className="lab-pac-form-label">Idade</label>
                        <div 
                            className="lab-pac-age-info" 
                            style={{
                                height: '38px',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                background: '#f1f5f9',
                                borderRadius: '6px',
                                color: '#334155',
                                fontWeight: 600,
                                fontSize: '0.85rem',
                                whiteSpace: 'nowrap',
                                padding: '0 0.5rem',
                                userSelect: 'none'
                            }}
                        >
                            {ageText}
                        </div>
                    </div>
                </div>
            </div>
            
            {/* LINHA DE ABAS COMPLEMENTARES */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
                {renderTab('documentos', 'Documentos', !!(hasRealDigits(formData.cpf) || hasRealString(formData.rg) || hasRealDigits(formData.cns)))}
                {renderTab('contatoEndereco', 'Contato e Endereço', contatoEnderecoPreenchido)}
                {renderTab('filiacao', 'Filiação', !!(hasRealString(formData.mother_name) || hasRealString(formData.father_name)))}
                {renderTab('observacoes', 'Observações e Status', !!(hasRealString(formData.notes)))}
            </div>

            {/* ÁREA DE CONTEÚDO DA ABA ATIVA */}
            {activeTab && (
                <div style={{ border: '1px solid #cbd5e1', borderRadius: '6px', background: '#f8fafc', padding: '1.25rem' }}>
                    
                    {/* CONTEÚDO DOCUMENTOS */}
                    {activeTab === 'documentos' && (
                        <div className="lab-pac-form-grid" style={{ gap: '1rem' }}>
                            <div className="lab-pac-form-group">
                                <label className="lab-pac-form-label">{requireCpfAndPhone ? 'CPF *' : 'CPF'}</label>
                                <input
                                    ref={patientRefs.cpfRef}
                                    type="text"
                                    name="cpf"
                                    className="lab-pac-form-input"
                                    placeholder="000.000.000-00"
                                    value={formData.cpf}
                                    onChange={onChange}
                                    disabled={isSaving || (requireCpfAndPhone && cpfUnavailable)}
                                    readOnly={readOnly}
                                    tabIndex={readOnly ? -1 : 0}
                                    style={
                                        readOnly
                                            ? readOnlyStyle
                                            : (requireCpfAndPhone && cpfUnavailable ? { backgroundColor: '#f1f5f9', color: '#94a3b8', cursor: 'not-allowed' } : {})
                                    }
                                />
                                {formErrors?.cpf && <span className="lab-pac-form-error">{formErrors.cpf}</span>}
                                {requireCpfAndPhone && !readOnly && (
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', marginTop: '0.35rem', fontSize: '0.82rem', color: '#475569', cursor: isSaving ? 'not-allowed' : 'pointer', userSelect: 'none' }}>
                                        <input
                                            type="checkbox"
                                            checked={Boolean(cpfUnavailable)}
                                            onChange={(e) => onToggleCpfUnavailable && onToggleCpfUnavailable(e.target.checked)}
                                            disabled={isSaving}
                                            style={{ width: '15px', height: '15px', cursor: isSaving ? 'not-allowed' : 'pointer' }}
                                        />
                                        <span>CPF não disponível</span>
                                    </label>
                                )}
                            </div>
                            <div className="lab-pac-form-group">
                                <label className="lab-pac-form-label">RG</label>
                                <input ref={patientRefs.rgRef} type="text" name="rg" className="lab-pac-form-input" placeholder="Apenas números ou letras" value={formData.rg} onChange={onChange} disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                            </div>
                            <div className="lab-pac-form-group">
                                <label className="lab-pac-form-label">CNS</label>
                                <input ref={patientRefs.cnsRef} type="text" name="cns" className="lab-pac-form-input" placeholder="15 dígitos" value={formData.cns} onChange={onChange} maxLength="15" disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                                {formErrors?.cns && <span className="lab-pac-form-error">{formErrors.cns}</span>}
                            </div>
                        </div>
                    )}

                    {/* CONTEÚDO CONTATO E ENDEREÇO */}
                    {activeTab === 'contatoEndereco' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                                {requireCpfAndPhone && !readOnly && (
                                    <span style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: 500 }}>
                                        <i>Informe pelo menos um contato telefônico*</i>
                                    </span>
                                )}
                                <div className="lab-pac-form-grid two-cols" style={{ gap: '1rem' }}>
                                    <div className="lab-pac-form-group">
                                        <label className="lab-pac-form-label">Celular</label>
                                        <input
                                            type="text"
                                            name="mobile"
                                            className="lab-pac-form-input"
                                            placeholder="(00) 00000-0000"
                                            value={formData.mobile}
                                            onChange={onChange}
                                            disabled={isSaving || (requireCpfAndPhone && phoneUnavailable)}
                                            readOnly={readOnly}
                                            tabIndex={readOnly ? -1 : 0}
                                            style={
                                                readOnly
                                                    ? readOnlyStyle
                                                    : (requireCpfAndPhone && phoneUnavailable ? { backgroundColor: '#f1f5f9', color: '#94a3b8', cursor: 'not-allowed' } : {})
                                            }
                                        />
                                        {formErrors?.mobile && <span className="lab-pac-form-error">{formErrors.mobile}</span>}
                                    </div>
                                    <div className="lab-pac-form-group">
                                        <label className="lab-pac-form-label">Telefone</label>
                                        <input
                                            type="text"
                                            name="phone"
                                            className="lab-pac-form-input"
                                            placeholder="(00) 0000-0000"
                                            value={formData.phone}
                                            onChange={onChange}
                                            disabled={isSaving || (requireCpfAndPhone && phoneUnavailable)}
                                            readOnly={readOnly}
                                            tabIndex={readOnly ? -1 : 0}
                                            style={
                                                readOnly
                                                    ? readOnlyStyle
                                                    : (requireCpfAndPhone && phoneUnavailable ? { backgroundColor: '#f1f5f9', color: '#94a3b8', cursor: 'not-allowed' } : {})
                                            }
                                        />
                                        {formErrors?.phone && <span className="lab-pac-form-error">{formErrors.phone}</span>}
                                    </div>
                                </div>
                                {requireCpfAndPhone && !readOnly && (
                                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', marginTop: '0.15rem', fontSize: '0.82rem', color: '#475569', cursor: isSaving ? 'not-allowed' : 'pointer', userSelect: 'none' }}>
                                        <input
                                            type="checkbox"
                                            checked={Boolean(phoneUnavailable)}
                                            onChange={(e) => onTogglePhoneUnavailable && onTogglePhoneUnavailable(e.target.checked)}
                                            disabled={isSaving}
                                            style={{ width: '15px', height: '15px', cursor: isSaving ? 'not-allowed' : 'pointer' }}
                                        />
                                        <span>Contato telefônico não disponível</span>
                                    </label>
                                )}
                            </div>
                            
                            <div style={{ borderTop: '1px dashed #cbd5e1', paddingTop: '1.25rem' }}>
                                <div style={{ fontSize: '0.85rem', fontWeight: 600, color: '#64748b', textTransform: 'uppercase', marginBottom: '0.75rem' }}>Endereço</div>
                                <div className="lab-pac-form-grid" style={{ gap: '1rem' }}>
                                    <div className="lab-pac-form-group">
                                        <label className="lab-pac-form-label">CEP</label>
                                        <input type="text" name="zip_code" className="lab-pac-form-input" placeholder="00000-000" value={formData.zip_code} onChange={onChange} disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                                    </div>
                                    <div className="lab-pac-form-group" style={{ gridColumn: 'span 2' }}>
                                        <label className="lab-pac-form-label">Logradouro</label>
                                        <input type="text" name="street" className="lab-pac-form-input" placeholder="Ex: Rua das Flores" value={formData.street} onChange={onChange} disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                                    </div>
                                    <div className="lab-pac-form-group">
                                        <label className="lab-pac-form-label">Número</label>
                                        <input type="text" name="number" className="lab-pac-form-input" placeholder="Ex: 123" value={formData.number} onChange={onChange} disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                                    </div>
                                    <div className="lab-pac-form-group" style={{ gridColumn: 'span 2' }}>
                                        <label className="lab-pac-form-label">Complemento</label>
                                        <input type="text" name="complement" className="lab-pac-form-input" placeholder="Ex: Apto 101" value={formData.complement} onChange={onChange} disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                                    </div>
                                    <div className="lab-pac-form-group">
                                        <label className="lab-pac-form-label">Bairro</label>
                                        <input type="text" name="district" className="lab-pac-form-input" placeholder="Ex: Centro" value={formData.district} onChange={onChange} disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                                    </div>
                                    <div className="lab-pac-form-group">
                                        <label className="lab-pac-form-label">Cidade</label>
                                        <input type="text" name="city" className="lab-pac-form-input" value={formData.city} onChange={onChange} disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                                    </div>
                                    <div className="lab-pac-form-group">
                                        <label className="lab-pac-form-label">Estado</label>
                                        <select name="state" className="lab-pac-form-select" value={formData.state} onChange={onChange} disabled={isSaving || readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}}>
                                            <option value="">Selecione...</option>
                                            <option value="PE">Pernambuco (PE)</option>
                                            <option value="PB">Paraíba (PB)</option>
                                            <option value="AL">Alagoas (AL)</option>
                                            <option value="SP">São Paulo (SP)</option>
                                            <option value="RJ">Rio de Janeiro (RJ)</option>
                                        </select>
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* CONTEÚDO FILIAÇÃO */}
                    {activeTab === 'filiacao' && (
                        <div className="lab-pac-form-grid two-cols" style={{ gap: '1rem' }}>
                            <div className="lab-pac-form-group" style={{ gridColumn: 'span 2' }}>
                                <label className="lab-pac-form-label" style={{ color: '#0ea5e9' }}>Nome da mãe</label>
                                <input type="text" name="mother_name" className="lab-pac-form-input" placeholder="Ex: Maria José da Silva" value={formData.mother_name} onChange={onChange} disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                            </div>
                            <div className="lab-pac-form-group" style={{ gridColumn: 'span 2' }}>
                                <label className="lab-pac-form-label">Nome do pai</label>
                                <input type="text" name="father_name" className="lab-pac-form-input" placeholder="Ex: João da Silva" value={formData.father_name} onChange={onChange} disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? readOnlyStyle : {}} />
                            </div>
                        </div>
                    )}

                    {/* CONTEÚDO OBSERVAÇÕES E STATUS */}
                    {activeTab === 'observacoes' && (
                        <div className="lab-pac-form-grid one-col" style={{ gap: '1rem' }}>
                            <div className="lab-pac-form-group">
                                <label className="lab-pac-form-label">Observações</label>
                                <textarea name="notes" className="lab-pac-form-textarea" placeholder="Observações adicionais..." value={formData.notes} onChange={onChange} maxLength="500" disabled={isSaving} readOnly={readOnly} tabIndex={readOnly ? -1 : 0} style={readOnly ? { ...readOnlyStyle, minHeight: '60px', resize: 'none' } : { minHeight: '60px' }}></textarea>
                            </div>
                            <div className="lab-pac-form-group" style={{ flexDirection: 'row', alignItems: 'center', gap: '0.5rem', marginTop: '0.2rem' }}>
                                <input type="checkbox" id="is_active_chk" name="is_active" checked={formData.is_active} onChange={onChange} disabled={isSaving || readOnly} tabIndex={readOnly ? -1 : 0} style={{ width: '18px', height: '18px', cursor: readOnly ? 'default' : 'pointer' }} />
                                <label htmlFor="is_active_chk" style={{ cursor: readOnly ? 'default' : 'pointer', fontWeight: 600, color: '#334155' }}>Paciente ativo</label>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
};

export default PacienteForm;
