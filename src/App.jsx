import React from 'react';
import { BrowserRouter, Routes, Route, Outlet, Navigate } from 'react-router-dom';
import MainLayout from './components/layout/MainLayout';
import { TenantProvider, useTenant } from './context/TenantContext';
import { AuthProvider } from './context/AuthContext';
import ProtectedRoute from './components/auth/ProtectedRoute';
import ScrollToTop from './components/ScrollToTop';
import { ComprasProvider } from './context/ComprasContext';
import { FarmaciaProvider } from './pages/farmacia/FarmaciaContext';

import Login from './pages/auth/Login';
import AcessoNegado from './pages/auth/AcessoNegado';
import Home from './pages/Home';

import Dashboard from './pages/Dashboard';
import OrdensFornecimento from './pages/OrdensFornecimento';
import OfDetails from './pages/OfDetails';
import OfPreview from './pages/OfPreview';
import NotasFiscais from './pages/NotasFiscais';
import Contratos from './pages/Contratos';
import Empenhos from './pages/Empenhos';
import EmpenhoDetails from './pages/EmpenhoDetails';
import Aditivos from './pages/Aditivos';
import Relatorios from './pages/Relatorios';
import Alertas from './pages/Alertas';
import Cadastros from './pages/Cadastros';
import Configuracoes from './pages/Configuracoes';
import ContractDetails from './pages/ContractDetails';

// Módulo Farmácia — Novas rotas (aditivo)
import FarmaciaLayout from './pages/farmacia/FarmaciaLayout';
import FarmaciaDashboard from './pages/farmacia/FarmaciaDashboard';
import FarmaciaEstoque from './pages/farmacia/FarmaciaEstoque';
import FarmaciaEntradas from './pages/farmacia/FarmaciaEntradas';
import FarmaciaSaidas from './pages/farmacia/FarmaciaSaidas';
import FarmaciaMovimentacoes from './pages/farmacia/FarmaciaMovimentacoes';
import FarmaciaAjustes from './pages/farmacia/FarmaciaAjustes';
import FarmaciaRelatorios from './pages/farmacia/FarmaciaRelatorios';
import FarmaciaUsuarios from './pages/farmacia/FarmaciaUsuarios';
import ComprasUsuarios from './pages/ComprasUsuarios';

// Módulo Planejamento
import PlanejamentoDashboard from './pages/planejamento/PlanejamentoDashboard';
import AcoesList from './pages/planejamento/AcoesList';
import AcaoDetails from './pages/planejamento/AcaoDetails';
import PlanejamentoUsuarios from './pages/planejamento/PlanejamentoUsuarios';
import PlanejamentoAtualizacoes from './pages/planejamento/PlanejamentoAtualizacoes';
import PlanejamentoEntraves from './pages/planejamento/PlanejamentoEntraves';
import PlanejamentoEstrategico from './pages/planejamento/PlanejamentoEstrategico';

// Módulo Laboratório (Mock)
import LaboratorioDashboard from './pages/laboratorio/LaboratorioDashboard';
import LaboratorioPlaceholder from './pages/laboratorio/LaboratorioPlaceholder';
import LaboratorioPacientes from './pages/laboratorio/LaboratorioPacientes';
import LaboratorioAtendimento from './pages/laboratorio/LaboratorioAtendimento';
import LaboratorioMapas from './pages/laboratorio/LaboratorioMapas';
import LaboratorioResultados from './pages/laboratorio/LaboratorioResultados';
import LaboratorioConferencia from './pages/laboratorio/LaboratorioConferencia';
import LaboratorioLaudos from './pages/laboratorio/LaboratorioLaudos';
import LaboratorioRelatorios from './pages/laboratorio/LaboratorioRelatorios';
import LaboratorioConfiguracoes from './pages/laboratorio/LaboratorioConfiguracoes';
import LaboratorioUsuarios from './pages/laboratorio/LaboratorioUsuarios';

// Helper para redirecionamento dinâmico do preview
const OfPreviewRedirect = () => {
  const { id } = useParams();
  return <Navigate to={`/compras/of-preview/${id}`} replace />;
};

// Container nativo do Tenant para rotas base
const AppContent = () => {
  const { loading } = useTenant();

  if (loading) {
    return (
      <div style={{ height: '100vh', width: '100vw', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', background: '#f8fafc', gap: '16px' }}>
        <div style={{ width: '40px', height: '40px', border: '3px solid rgba(0, 150, 125, 0.1)', borderTopColor: '#00967d', borderRadius: '50%', animation: 'spin 0.8s linear infinite' }} />
        <span style={{ fontSize: '14px', fontWeight: 600, color: '#64748b' }}>Carregando dados globais...</span>
      </div>
    );
  }

  return <Outlet />;
};

function App() {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <AuthProvider>
        <TenantProvider>
          <ComprasProvider>
            <FarmaciaProvider>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/acesso-negado" element={<AcessoNegado />} />
            
            <Route path="/home" element={<ProtectedRoute><Home /></ProtectedRoute>} />

            {/* Core de Rotas Protegidas - App Content espera Carregamento do Tenant após Auth */}
            <Route element={<AppContent />}>
                
                {/* TELA PRINCIPAL - Shell (Navbar + Sidebar) comum a todos os módulos permitidos */}
                <Route path="/" element={<ProtectedRoute><MainLayout /></ProtectedRoute>}>
                  
                  {/* Central Router: Base Vazia deve Ir Para Home Pós-Login */}
                  <Route path="/" element={<Navigate to="/home" replace />} />
                  <Route path="/dashboard" element={<Navigate to="/compras/dashboard" replace />} />
                  <Route path="/ordens-fornecimento" element={<Navigate to="/compras/ordens-fornecimento" replace />} />
                  <Route path="/notas-fiscais" element={<Navigate to="/compras/notas-fiscais" replace />} />
                  <Route path="/contratos" element={<Navigate to="/compras/contratos" replace />} />
                  <Route path="/empenhos" element={<Navigate to="/compras/empenhos" replace />} />
                  <Route path="/aditivos" element={<Navigate to="/compras/aditivos" replace />} />
                  <Route path="/relatorios" element={<Navigate to="/compras/relatorios" replace />} />
                  <Route path="/alertas" element={<Navigate to="/compras/alertas" replace />} />
                  <Route path="/cadastros" element={<Navigate to="/compras/cadastros" replace />} />
                  <Route path="/configuracoes" element={<Navigate to="/compras/configuracoes" replace />} />
                  
                  {/* --- Galho Restrito: COMPRAS --- */}
                  <Route path="compras" element={<ProtectedRoute module="COMPRAS" />}>
                    <Route index element={<Navigate to="dashboard" replace />} />
                    <Route path="dashboard" element={<Dashboard />} />
                    <Route path="ordens-fornecimento" element={<OrdensFornecimento />} />
                    <Route path="ordens-fornecimento/:id" element={<OfDetails />} />
                    <Route path="notas-fiscais" element={<NotasFiscais />} />
                    <Route path="contratos" element={<Contratos />} />
                    <Route path="empenhos" element={<Empenhos />} />
                    <Route path="aditivos" element={<Aditivos />} />
                    <Route path="relatorios" element={<Relatorios />} />
                    <Route path="alertas" element={<Alertas />} />
                    <Route path="cadastros" element={<Cadastros />} />
                    <Route path="configuracoes" element={<Configuracoes />} />
                    <Route path="contratos/:id" element={<ContractDetails />} />
                    <Route path="empenhos/:id" element={<EmpenhoDetails />} />
                    <Route path="usuarios" element={<ComprasUsuarios />} />
                  </Route>

                  {/* --- Galho Restrito: FARMÁCIA --- */}
                  <Route path="farmacia" element={<ProtectedRoute module="FARMACIA" />}>
                    <Route element={<FarmaciaLayout />}>
                      <Route index element={<Navigate to="dashboard" replace />} />
                      <Route path="dashboard" element={<FarmaciaDashboard />} />
                      <Route path="estoque" element={<FarmaciaEstoque />} />
                      <Route path="entradas" element={<FarmaciaEntradas />} />
                      <Route path="saidas" element={<FarmaciaSaidas />} />
                      <Route path="movimentacoes" element={<FarmaciaMovimentacoes />} />
                      <Route path="ajustes" element={<FarmaciaAjustes />} />
                      <Route path="relatorios" element={<FarmaciaRelatorios />} />
                      <Route path="usuarios" element={<FarmaciaUsuarios />} />
                    </Route>
                  </Route>

                {/* --- Galho Restrito: PLANEJAMENTO ESTRATÉGICO --- */}
                    <Route path="planejamento" element={<ProtectedRoute module="PLANEJAMENTO_ESTRATEGICO" />}>
                      <Route index element={<Navigate to="dashboard" replace />} />
                      <Route path="dashboard" element={<PlanejamentoDashboard />} />
                      <Route path="acoes" element={<AcoesList />} />
                      <Route path="acoes/:id" element={<AcaoDetails />} />
                      <Route path="atualizacoes" element={<PlanejamentoAtualizacoes />} />
                      <Route path="entraves" element={<PlanejamentoEntraves />} />
                      <Route path="plano-estrategico" element={<PlanejamentoEstrategico />} />
                      <Route path="usuarios" element={<PlanejamentoUsuarios />} />
                    </Route>

                {/* --- Galho Restrito: LABORATÓRIO (Mock Visual) --- */}
                    <Route path="laboratorio" element={<ProtectedRoute module="LABORATORIO" />}>
                      <Route index element={<Navigate to="dashboard" replace />} />
                      <Route path="dashboard" element={<LaboratorioDashboard />} />
                      <Route path="pacientes" element={<LaboratorioPacientes />} />
                      <Route path="atendimento" element={<LaboratorioAtendimento />} />
                      <Route path="coleta" element={<LaboratorioAtendimento />} />
                      <Route path="mapas" element={<LaboratorioMapas />} />
                      <Route path="resultados" element={<LaboratorioResultados />} />
                      <Route path="conferencia" element={<LaboratorioConferencia />} />
                      <Route path="laudos" element={<LaboratorioLaudos />} />
                      <Route path="relatorios" element={<LaboratorioRelatorios />} />
                      <Route path="configuracoes" element={<LaboratorioConfiguracoes />} />
                      <Route path="usuarios" element={<LaboratorioUsuarios />} />
                    </Route>

                </Route>

                {/* Print/Preview Solto sem MainLayout */}
                {/* Fallback de preview antigo */}
                <Route path="/of-preview/:id" element={<OfPreviewRedirect />} />
                <Route path="/compras/of-preview/:id" element={<ProtectedRoute module="COMPRAS"><OfPreview /></ProtectedRoute>} />
                
            </Route>
          </Routes>
            </FarmaciaProvider>
          </ComprasProvider>
        </TenantProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}

export default App;
