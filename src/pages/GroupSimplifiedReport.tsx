import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import {
  ArrowLeft, Download, FileSpreadsheet, Users as UsersIcon,
  AlertCircle, LayoutList, Ruler, Scale, Activity, Percent, X,
  ArrowUp, ArrowDown, ArrowUpDown, ArrowUpRight, ArrowDownRight, Minus, Upload, ChevronLeft, ChevronRight, Trash2
} from 'lucide-react';
import { Loading } from '../components/Loading';
import {
  SIMPLIFIED_REPORT_COLUMNS,
  createDefaultSimplifiedReportSelections
} from '../types/simplifiedReport';
import type { SimplifiedReportColumnKey, SimplifiedReportColumnMeta } from '../types/simplifiedReport';
import { useLocalStorage } from '../hooks/useLocalStorage';
import { generateTableReportPdf } from '../utils/pdfReport';
import { calculateMetrics, calculateAge } from '../utils/metrics';
import * as Mapper from '../utils/mapper';
import apiService from '../services/api.service';
import type { AthleteGroupViewModel } from '../types/api';
import type { Athlete } from '../types/athlete';
import type { Assessment } from '../types/assessment';
import { useGroups } from '../hooks/useGroups';
import './GroupSimplifiedReport.css';

/* ─── Types ────────────────────────────────────────────────────────────── */

interface SimplifiedReportRow {
  memberId: string;
  nome: string;
  posicao: string;
  categoria: string;
  idade: number;
  altura: number;
  peso: number;
  sumDobras: number;
  faulkner: number;
  pollock: number;
  mediaFP: number;
  dpvc: number;
  alturaPrevista: number;
  relacaoMusculoOsso: number;
  relacaoMusculoGordura: number;
  difCoxa: number;
  difPantu: number;
  difBraco: number;
  dataAvaliacao?: string;
  anterior: Partial<Record<SimplifiedReportColumnKey, number>> | null;
}

type FatColorKey = 'yellow' | 'green' | 'orange' | 'red';

type SortKey = 'nome' | 'posicao' | 'dataAvaliacao' | SimplifiedReportColumnKey;
type SortDirection = 'asc' | 'desc';
interface SortState { key: SortKey; direction: SortDirection }

/* ─── Constants ─────────────────────────────────────────────────────────── */

const FAT_COLUMN_KEYS: SimplifiedReportColumnKey[] = ['faulkner', 'pollock', 'mediaFP'];

const FAT_LEGEND: { key: FatColorKey; label: string }[] = [
  { key: 'yellow', label: '< 8%' },
  { key: 'green', label: '8 – 9,99%' },
  { key: 'orange', label: '10 – 11,99%' },
  { key: 'red', label: '>= 12%' }
];

const COLUMN_ICONS: Partial<Record<SimplifiedReportColumnKey, React.ReactNode>> = {
  altura: <Ruler size={14} />,
  peso: <Scale size={14} />,
  sumDobras: <Activity size={14} />,
  faulkner: <Percent size={14} />,
  pollock: <Percent size={14} />,
  mediaFP: <Percent size={14} />,
  dpvc: <Ruler size={14} />,
  alturaPrevista: <Ruler size={14} />,
  relacaoMusculoOsso: <Activity size={14} />,
  relacaoMusculoGordura: <Activity size={14} />,
  difCoxa: <Activity size={14} />,
  difPantu: <Activity size={14} />,
  difBraco: <Activity size={14} />
};

/* ─── Helpers ───────────────────────────────────────────────────────────── */

function getFatColorKey(pct: number): FatColorKey | null {
  if (!Number.isFinite(pct) || pct <= 0) return null;
  if (pct < 8) return 'yellow';
  if (pct < 10) return 'green';
  if (pct < 12) return 'orange';
  return 'red';
}

const DPVC_KEY: SimplifiedReportColumnKey = 'dpvc';

// Colunas com evolução vs. última avaliação; true = "menor é melhor" (mesma regra do dashboard principal)
const TREND_INVERSE_GOOD: Partial<Record<SimplifiedReportColumnKey, boolean>> = {
  peso: true,
  sumDobras: true,
  faulkner: true,
  pollock: true,
  mediaFP: true,
  dpvc: false,
  relacaoMusculoOsso: false,
  relacaoMusculoGordura: false,
  difCoxa: true,
  difPantu: true,
  difBraco: true
};

const formatDate = (dateStr?: string) => {
  if (!dateStr) return '-';
  const [yyyy, mm, dd] = dateStr.split('T')[0].split('-');
  return `${dd}/${mm}/${yyyy}`;
};

function computeEvalValues(assessment: Assessment, athlete: Athlete) {
  const pollockMetrics = calculateMetrics(assessment, athlete, 'pollock');
  const faulknerMetrics = calculateMetrics(assessment, athlete, 'faulkner');
  if (!pollockMetrics && !faulknerMetrics) return null;

  const faulknerPct = faulknerMetrics?.percentualGordura ?? 0;
  const pollockPct = pollockMetrics?.percentualGordura ?? 0;
  const validPcts = [faulknerPct, pollockPct].filter(v => v > 0);
  const mediaFP = validPcts.length > 0 ? validPcts.reduce((a, b) => a + b, 0) / validPcts.length : 0;

  const base = (pollockMetrics ?? faulknerMetrics)!;
  // Relações usam a gordura média (Pollock/Faulkner), coerente com a coluna de média do relatório
  const gorduraMedia = (base.peso * mediaFP) / 100;
  const relacaoMusculoOsso = base.relacaoMusculoOsso;
  const relacaoMusculoGordura = (base.massaMuscular > 0 && gorduraMedia > 0) ? base.massaMuscular / gorduraMedia : 0;

  return { base, faulknerPct, pollockPct, mediaFP, relacaoMusculoOsso, relacaoMusculoGordura };
}

const average = (values: number[], allowNegative = false) => {
  const valid = values.filter(v => Number.isFinite(v) && (allowNegative || v > 0));
  if (valid.length === 0) return 0;
  return valid.reduce((acc, v) => acc + v, 0) / valid.length;
};

const formatNumber = (val: number | undefined, decimals = 1, allowNegative = false) => {
  if (val === undefined || val === null || !Number.isFinite(val) || (!allowNegative && val <= 0)) return '-';
  return val.toFixed(decimals).replace('.', ',');
};

function decimalsFor(key: SimplifiedReportColumnKey) {
  if (key === 'sumDobras' || key === 'altura' || key === 'peso' || key === 'alturaPrevista') return 1;
  return 2;
}

function getTrend(key: SimplifiedReportColumnKey, current: number, previous?: number, allowNegative = false) {
  const inverseGood = TREND_INVERSE_GOOD[key];
  if (inverseGood === undefined || previous === undefined) return null;
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  if (!allowNegative && (current <= 0 || previous <= 0)) return null;
  const decimals = decimalsFor(key);
  const diff = current - previous;
  if (Number(diff.toFixed(decimals)) === 0) {
    return { direction: 'neutral' as const, className: 'sr-trend-neutral', value: (0).toFixed(decimals).replace('.', ',') };
  }
  const isUp = diff > 0;
  return {
    direction: isUp ? 'up' as const : 'down' as const,
    className: (inverseGood ? !isUp : isUp) ? 'sr-trend-good' : 'sr-trend-bad',
    value: Math.abs(diff).toFixed(decimals).replace('.', ',')
  };
}

function sanitizeFileName(name: string) {
  return name.replace(/\s+/g, '_').replace(/[\\/:*?"<>|]/g, '');
}

/* ─── Component ─────────────────────────────────────────────────────────── */

export default function GroupSimplifiedReport() {
  const { groupId } = useParams<{ groupId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { groups, loading: groupsLoading, refreshGroups } = useGroups();

  const stateMembers: AthleteGroupViewModel['members'] | undefined =
    (location.state as { filteredMembers?: AthleteGroupViewModel['members'] } | null)?.filteredMembers;

  const group = groups.find(g => g.id === groupId);
  const members: AthleteGroupViewModel['members'] = stateMembers ?? group?.members ?? [];
  const memberIdsKey = members.map(m => m.id).join(',');

  const [storedSelections, setSelections] = useLocalStorage(
    '@BodyMetrics:simplifiedReportColumns',
    createDefaultSimplifiedReportSelections()
  );
  // Colunas novas não existem na seleção salva no navegador; completa com o padrão (ligadas)
  const selections = useMemo(
    () => ({ ...createDefaultSimplifiedReportSelections(), ...storedSelections }),
    [storedSelections]
  );

  const [sortState, setSortState] = useLocalStorage<SortState | null>(
    '@BodyMetrics:simplifiedReportSort',
    null
  );

  const [logos, setLogos] = useLocalStorage<string[]>('@BodyMetrics:reportLogos', []);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const handleLogoUpload = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) {
      Array.from(e.target.files).forEach(file => {
        const reader = new FileReader();
        reader.onload = (event) => {
          if (event.target?.result) {
            setLogos(prev => [...prev, event.target!.result as string]);
          }
        };
        reader.readAsDataURL(file);
      });
    }
  };

  const removeLogo = (index: number) => {
    setLogos(prev => prev.filter((_, i) => i !== index));
  };

  const moveLogo = (index: number, direction: 'left' | 'right') => {
    setLogos(prev => {
      const newLogos = [...prev];
      const swapIndex = direction === 'left' ? index - 1 : index + 1;
      if (swapIndex < 0 || swapIndex >= newLogos.length) return prev;
      [newLogos[index], newLogos[swapIndex]] = [newLogos[swapIndex], newLogos[index]];
      return newLogos;
    });
  };

  const [rows, setRows] = useState<SimplifiedReportRow[]>([]);
  const [removedIds, setRemovedIds] = useState<Set<string>>(new Set());
  const [skipped, setSkipped] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const loadRequestId = useRef(0);
  const paperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!group && !groupsLoading) refreshGroups();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- dependency list is intentional; adding the missing dependency would re-run the effect
  }, [groupId]);

  useEffect(() => {
    if (members.length === 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- resets/derives local state when props change; restructuring would alter render timing
      setRows([]);
      setRemovedIds(new Set());
      setSkipped([]);
      return;
    }

    const requestId = ++loadRequestId.current;
    setIsLoading(true);

    (async () => {
      const prepared: SimplifiedReportRow[] = [];
      const skippedNames: string[] = [];

      for (const member of members) {
        try {
          const fullAthlete = await apiService.getAthleteById(member.id);
          const mappedAthlete = Mapper.mapNewToOldAthlete(fullAthlete);
          const assessments = fullAthlete.physicalAssessments
            .map(pa => Mapper.mapPhysicalAssessmentToAssessment(pa, fullAthlete.id))
            .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

          if (assessments.length === 0) {
            skippedNames.push(member.fullName);
            continue;
          }

          const currentEval = assessments[0];
          const current = computeEvalValues(currentEval, mappedAthlete);

          if (!current) {
            skippedNames.push(member.fullName);
            continue;
          }

          const { base, faulknerPct, pollockPct, mediaFP, relacaoMusculoOsso, relacaoMusculoGordura } = current;
          const previousEval = assessments[1];
          const previous = previousEval ? computeEvalValues(previousEval, mappedAthlete) : null;

          prepared.push({
            memberId: member.id,
            nome: mappedAthlete.name,
            posicao: member.sector || (mappedAthlete as typeof mappedAthlete & { sector?: string }).sector || '-',
            categoria: mappedAthlete.category || member.category || '-',
            idade: calculateAge(mappedAthlete.birthDate, currentEval.date),
            altura: base.altura,
            peso: base.peso,
            sumDobras: base.sumDobras,
            faulkner: faulknerPct,
            pollock: pollockPct,
            mediaFP,
            dpvc: base.dpvc,
            alturaPrevista: base.alturaPrevista,
            relacaoMusculoOsso,
            relacaoMusculoGordura,
            difCoxa: base.simetria.coxa.diff,
            difPantu: base.simetria.pantu.diff,
            difBraco: base.simetria.braco.diff,
            dataAvaliacao: currentEval.date,
            anterior: previous ? {
              peso: previous.base.peso,
              sumDobras: previous.base.sumDobras,
              faulkner: previous.faulknerPct,
              pollock: previous.pollockPct,
              mediaFP: previous.mediaFP,
              relacaoMusculoOsso: previous.relacaoMusculoOsso,
              relacaoMusculoGordura: previous.relacaoMusculoGordura,
              dpvc: previous.base.hasDpvc ? previous.base.dpvc : undefined,
              difCoxa: previous.base.simetria.coxa.diff,
              difPantu: previous.base.simetria.pantu.diff,
              difBraco: previous.base.simetria.braco.diff
            } : null
          });
        } catch (err) {
          console.error('Erro ao carregar dados do atleta', member.fullName, err);
          skippedNames.push(member.fullName);
        }
      }

      if (loadRequestId.current !== requestId) return;
      setRows(prepared);
      setRemovedIds(new Set());
      setSkipped(skippedNames);
      setIsLoading(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberIdsKey]);

  const visibleMetricColumns = useMemo(
    () =>
      SIMPLIFIED_REPORT_COLUMNS.filter(
        c => selections[c.key] && c.key !== 'categoria' && c.key !== 'idade'
      ),
    [selections]
  );
  const avgMetricColumns = useMemo(() => visibleMetricColumns.filter(c => c.hasAverage), [visibleMetricColumns]);
  const showCategoria = selections.categoria;
  const showIdade = selections.idade;

  const visibleRows = useMemo(() => rows.filter(r => !removedIds.has(r.memberId)), [rows, removedIds]);

  const sortedRows = useMemo(() => {
    if (!sortState) return visibleRows;
    const { key, direction } = sortState;
    const sign = direction === 'asc' ? 1 : -1;
    return [...visibleRows].sort((a, b) => {
      const va = a[key as keyof SimplifiedReportRow] ?? '';
      const vb = b[key as keyof SimplifiedReportRow] ?? '';
      if (typeof va === 'string' && typeof vb === 'string') {
        return va.localeCompare(vb, 'pt-BR') * sign;
      }
      return ((va as number) - (vb as number)) * sign;
    });
  }, [visibleRows, sortState]);

  const handleSort = (key: SortKey) => {
    setSortState(prev => {
      if (prev?.key === key) {
        return prev.direction === 'asc' ? { key, direction: 'desc' } : null;
      }
      return { key, direction: 'asc' };
    });
  };

  const sortIcon = (key: SortKey) => {
    if (sortState?.key !== key) return <ArrowUpDown size={12} className="sr-sort-icon sr-sort-icon-idle pdf-hide" />;
    return sortState.direction === 'asc'
      ? <ArrowUp size={12} className="sr-sort-icon sr-sort-icon-active pdf-hide" />
      : <ArrowDown size={12} className="sr-sort-icon sr-sort-icon-active pdf-hide" />;
  };

  const avgValues = useMemo(() => {
    const map: Partial<Record<SimplifiedReportColumnKey, number>> = {};
    avgMetricColumns.forEach(col => {
      map[col.key] = average(visibleRows.map(r => r[col.key] as number), col.key === DPVC_KEY);
    });
    return map;
  }, [avgMetricColumns, visibleRows]);

  const allSelected = SIMPLIFIED_REPORT_COLUMNS.every(c => selections[c.key]);
  const toggleAll = () => {
    const next = !allSelected;
    const updated = { ...selections };
    SIMPLIFIED_REPORT_COLUMNS.forEach(c => { updated[c.key] = next; });
    setSelections(updated);
  };

  const handleDownloadPdf = async () => {
    if (!paperRef.current || visibleRows.length === 0) return;
    setIsGenerating(true);
    try {
      const pdf = await generateTableReportPdf(paperRef.current, {
        headerSelector: '.sr-pdf-header',
        tableSelector: '.sr-table'
      });
      const fileName = `Relatorio_Resumido_${sanitizeFileName(group?.name ?? 'Grupo')}_${new Date().toISOString().split('T')[0]}.pdf`;
      pdf.save(fileName);
    } finally {
      setIsGenerating(false);
    }
  };

  const renderFatCell = (val: number, col: SimplifiedReportColumnMeta, previous?: number) => {
    const allowNegative = col.key === DPVC_KEY;
    const formatted = formatNumber(val, decimalsFor(col.key), allowNegative);
    const isFat = FAT_COLUMN_KEYS.includes(col.key);
    const colorKey = isFat ? getFatColorKey(val) : null;
    const unitSuffix = col.unit && formatted !== '-' ? ` ${col.unit}` : '';
    const avgVal = col.hasAverage ? avgValues[col.key] : undefined;
    const avgFormatted = avgVal !== undefined ? formatNumber(avgVal, decimalsFor(col.key), allowNegative) : null;
    const trend = getTrend(col.key, val, previous, allowNegative);
    return (
      <span className="sr-cell-numeric-inner">
        <span className="sr-value-slot">
          <span className={colorKey ? `sr-fat-badge sr-fat-${colorKey}` : ''}>
            {formatted}{unitSuffix}
          </span>
        </span>
        {(TREND_INVERSE_GOOD[col.key] !== undefined || col.hasAverage) && (
          <span className={`sr-trend-slot ${trend ? `sr-trend ${trend.className}` : ''}`} title={trend ? 'Evolução vs. avaliação anterior' : undefined}>
            {trend && (
              <>
                {trend.direction === 'neutral' ? <Minus size={11} /> : trend.direction === 'up' ? <ArrowUpRight size={11} /> : <ArrowDownRight size={11} />}
                {trend.value}
              </>
            )}
          </span>
        )}
        {col.hasAverage && (
          <span className="sr-avg-inline">{avgFormatted ? `(${avgFormatted}${unitSuffix})` : ''}</span>
        )}
      </span>
    );
  };

  const groupName = group?.name ?? (location.state as { groupName?: string } | null)?.groupName ?? 'Grupo';
  const generatedAt = new Date().toLocaleDateString('pt-BR');

  if (groupsLoading && !group && members.length === 0) {
    return <Loading fullScreen message="Carregando grupo..." />;
  }

  return (
    <div className="sr-page">
      {/* ── Page header ── */}
      <div className="sr-page-header container">
        <div className="sr-page-header-left">
          <button className="back-link" onClick={() => navigate(`/groups/${groupId}`)}>
            <ArrowLeft size={18} /> Voltar para o Grupo
          </button>
          <div className="sr-title-row">
            <div className="sr-title-icon">
              <FileSpreadsheet size={22} />
            </div>
            <div>
              <h1 className="sr-page-title">Relatório Resumido</h1>
              <p className="sr-page-subtitle">{groupName}</p>
            </div>
          </div>
        </div>
        <button
          className="btn btn-primary sr-export-btn"
          onClick={handleDownloadPdf}
          disabled={isGenerating || isLoading || visibleRows.length === 0}
        >
          {isGenerating ? 'Gerando...' : <><Download size={18} /> Exportar PDF</>}
        </button>
      </div>

      {/* ── Main layout ── */}
      <div className="sr-layout container">
        {/* Sidebar */}
        <aside className="sr-sidebar">
          <div className="sr-logos-manager">
            <h3>Logos do Relatório</h3>
            <p>Adicione logos para o cabeçalho do relatório (PNG).</p>

            <div className="sr-logos-list">
              {logos.map((logo, idx) => (
                <div key={idx} className="sr-logo-item">
                  <img src={logo} alt={`Logo ${idx}`} className="sr-logo-thumbnail" />
                  <div className="sr-logo-actions">
                    <button onClick={() => moveLogo(idx, 'left')} disabled={idx === 0}><ChevronLeft size={16} /></button>
                    <button onClick={() => removeLogo(idx)} className="sr-logo-danger"><Trash2 size={16} /></button>
                    <button onClick={() => moveLogo(idx, 'right')} disabled={idx === logos.length - 1}><ChevronRight size={16} /></button>
                  </div>
                </div>
              ))}
            </div>

            <input
              type="file"
              accept="image/png, image/jpeg"
              multiple
              ref={logoInputRef}
              style={{ display: 'none' }}
              onChange={handleLogoUpload}
            />
            <button className="btn btn-secondary sr-logo-upload-btn" onClick={() => logoInputRef.current?.click()}>
              <Upload size={18} /> Adicionar Logo
            </button>
          </div>

          <div className="sr-sidebar-intro">
            <div className="sr-sidebar-icon"><LayoutList size={18} /></div>
            <div>
              <h3>Colunas</h3>
              <p>Escolha quais métricas aparecem na lista e no PDF.</p>
            </div>
          </div>

          <div className="sr-legend">
            <span className="sr-legend-title">%Gordura</span>
            {FAT_LEGEND.map(item => (
              <span key={item.key} className={`sr-legend-chip sr-fat-${item.key}`}>{item.label}</span>
            ))}
          </div>

          <div className="sr-columns-list">
            <div className="sr-columns-header">
              <strong>Nome sempre incluído</strong>
              <button className="btn-text" onClick={toggleAll}>{allSelected ? 'Nenhum' : 'Todos'}</button>
            </div>
            {SIMPLIFIED_REPORT_COLUMNS.map(col => (
              <label key={col.key} className="sr-column-item">
                <input
                  type="checkbox"
                  checked={!!selections[col.key]}
                  onChange={() => setSelections(prev => ({ ...prev, [col.key]: !prev[col.key] }))}
                />
                <span className="sr-column-label">{col.label}</span>
                {col.hasAverage && <span className="sr-avg-tag">média</span>}
              </label>
            ))}
          </div>
        </aside>

        {/* Content */}
        <main className="sr-main">
          {!isLoading && skipped.length > 0 && (
            <div className="sr-skipped-banner" tabIndex={0}>
              <AlertCircle size={14} />
              <span>
                {skipped.length} sem avaliação (não{' '}
                {skipped.length === 1 ? 'entrará' : 'entrarão'} no relatório)
              </span>
              <div className="sr-skipped-tooltip">
                <span className="sr-skipped-tooltip-title">Sem avaliação cadastrada</span>
                <ul>{skipped.map(name => <li key={name}>{name}</li>)}</ul>
              </div>
            </div>
          )}

          {isLoading && (
            <div className="sr-centered">
              <Loading message="Carregando dados dos atletas..." />
            </div>
          )}

          {!isLoading && visibleRows.length === 0 && (
            <div className="sr-centered">
              <UsersIcon size={48} color="var(--color-text-light)" />
              <p className="sr-empty-text">
                {rows.length > 0
                  ? 'Todos os atletas foram removidos do relatório.'
                  : 'Nenhum atleta selecionado possui avaliação cadastrada.'}
              </p>
            </div>
          )}

          {!isLoading && visibleRows.length > 0 && (
            <div className="sr-table-card" ref={paperRef}>
              {/* PDF-only header */}
              <div className="sr-pdf-header">
                <div className="sr-pdf-header-left">
                  {logos.length > 0 && (
                    <div className="sr-pdf-header-logos">
                      {logos.map((logo, idx) => (
                        <img key={idx} src={logo} alt={`Logo ${idx}`} className="sr-pdf-header-logo-img" />
                      ))}
                    </div>
                  )}
                  <div className="sr-pdf-header-info">
                    <FileSpreadsheet size={18} />
                    <div>
                      <strong>Relatório Resumido do Grupo</strong>
                      <span>{groupName} · {visibleRows.length} de {members.length} atleta(s) · Gerado em {generatedAt}</span>
                    </div>
                  </div>
                </div>
                <div className="sr-legend">
                  <span className="sr-legend-title">%Gordura</span>
                  {FAT_LEGEND.map(item => (
                    <span key={item.key} className={`sr-legend-chip sr-fat-${item.key}`}>{item.label}</span>
                  ))}
                </div>
              </div>

              <div className="sr-table-scroll">
                <table className="sr-table">
                  <thead>
                    <tr>
                      <th className="sr-th sr-th-remove pdf-hide" />
                      <th className="sr-th sr-th-name sr-th-sortable" onClick={() => handleSort('nome')}>
                        ATLETAS {sortIcon('nome')}
                        <span
                          className="sr-th-sub sr-th-sub-sortable"
                          title="Ordenar por data da avaliação"
                          onClick={(e) => { e.stopPropagation(); handleSort('dataAvaliacao'); }}
                        >
                          (data da avaliação) {sortIcon('dataAvaliacao')}
                        </span>
                      </th>
                      <th className="sr-th sr-th-sortable" onClick={() => handleSort('posicao')}>
                        Posição {sortIcon('posicao')}
                      </th>
                      {showCategoria && (
                        <th className="sr-th sr-th-sortable" onClick={() => handleSort('categoria')}>
                          Categoria {sortIcon('categoria')}
                        </th>
                      )}
                      {showIdade && (
                        <th className="sr-th sr-th-numeric sr-th-sortable" onClick={() => handleSort('idade')}>
                          <span className="sr-th-grid">
                            <span className="sr-th-side sr-th-side-left" />
                            <span className="sr-th-text">Idade</span>
                            <span className="sr-th-side sr-th-side-right">{sortIcon('idade')}</span>
                          </span>
                        </th>
                      )}
                      {visibleMetricColumns.map(col => (
                        <th key={col.key} className="sr-th sr-th-numeric sr-th-sortable" onClick={() => handleSort(col.key)}>
                          <span className="sr-th-grid">
                            <span className="sr-th-side sr-th-side-left">
                              {!FAT_COLUMN_KEYS.includes(col.key) && <span className="sr-th-icon">{COLUMN_ICONS[col.key]}</span>}
                            </span>
                            <span className="sr-th-text">{col.label}</span>
                            <span className="sr-th-side sr-th-side-right">
                              {col.unit && !FAT_COLUMN_KEYS.includes(col.key) && <span className="sr-th-unit">({col.unit})</span>}
                              {sortIcon(col.key)}
                            </span>
                          </span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRows.map((row, idx) => (
                      <tr
                        key={row.memberId}
                        className="sr-table-row"
                        style={{ animationDelay: `${idx * 25}ms` }}
                      >
                        <td className="sr-cell-remove pdf-hide">
                          <button
                            type="button"
                            className="sr-remove-btn"
                            title="Remover atleta do relatório"
                            onClick={() => setRemovedIds(prev => new Set(prev).add(row.memberId))}
                          >
                            <X size={14} />
                          </button>
                        </td>
                        <td className="sr-cell-name">
                          <span className="sr-name-text">{row.nome}</span>
                          <span className="sr-date-tag">{formatDate(row.dataAvaliacao)}</span>
                        </td>
                        <td className="sr-cell-posicao">{row.posicao}</td>
                        {showCategoria && <td className="sr-cell-categoria">{row.categoria}</td>}
                        {showIdade && (
                          <td className="sr-cell-numeric">
                            {row.idade > 0 ? `${row.idade} anos` : '-'}
                          </td>
                        )}
                        {visibleMetricColumns.map(col => (
                          <td key={col.key} className="sr-cell-numeric">
                            {renderFatCell(row[col.key] as number, col, row.anterior?.[col.key])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
