import React, { useState, useEffect, useMemo } from 'react';
import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  setDoc,
  onSnapshot,
} from 'firebase/firestore';
import {
  LayoutDashboard,
  FileSearch,
  Database,
  ListChecks,
  AlertTriangle,
  Download,
  Sparkles,
  Save,
  RotateCcw,
  ClipboardPaste,
  Bot,
  Loader2,
  ChevronDown,
  ChevronUp,
  Zap,
  CheckSquare,
  Users,
} from 'lucide-react';

// ============================================================================
// CONFIGURAZIONE FIREBASE CONDIVISA (sciscreen-team)
// ============================================================================
const firebaseConfig = {
  apiKey: 'AIzaSyAFnDPJX7Isuj2dytOidFVNxbD_t6wL73U',
  authDomain: 'sciscreen-team.firebaseapp.com',
  projectId: 'sciscreen-team',
  storageBucket: 'sciscreen-team.firebasestorage.app',
  messagingSenderId: '193988303652',
  appId: '1:193988303652:web:bd4b51ee7bc356709631b1',
  measurementId: 'G-VY1GBXE5DF',
};

const appId = typeof __app_id !== 'undefined' ? __app_id : 'sciscreen-team';
const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);

// ============================================================================
// COMPONENTI HELPER SICURI
// ============================================================================
function StatusBadge({ status, label }) {
  const styles = {
    include: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    exclude: 'bg-rose-50 text-rose-700 border-rose-200',
    maybe: 'bg-amber-50 text-amber-700 border-amber-200',
    conflict: 'bg-purple-50 text-purple-700 border-purple-200',
    unscreened: 'bg-slate-100 text-slate-600 border-slate-200',
  };
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
        styles[status] || styles.unscreened
      }`}
    >
      {label || 'In attesa'}
    </span>
  );
}

function HighlightedAbstract({ text, criteria = [] }) {
  if (!text) return <p className="text-sm text-slate-400 italic">Nessun abstract disponibile.</p>;
  const incWords = criteria
    .filter((c) => c.type === 'include')
    .flatMap((c) => (c.keywords || '').split(','))
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w.length >= 3);
  const excWords = criteria
    .filter((c) => c.type === 'exclude')
    .flatMap((c) => (c.keywords || '').split(','))
    .map((w) => w.trim().toLowerCase())
    .filter((w) => w.length >= 3);

  const allWords = Array.from(new Set([...incWords, ...excWords])).sort(
    (a, b) => b.length - a.length
  );

  if (allWords.length === 0) {
    return <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">{text}</p>;
  }

  const escaped = allWords.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  const parts = String(text).split(regex);

  return (
    <p className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap">
      {parts.map((part, i) => {
        const low = part.toLowerCase();
        if (excWords.includes(low)) {
          return (
            <mark key={i} className="bg-rose-100 text-rose-900 rounded px-0.5 font-medium">
              {part}
            </mark>
          );
        }
        if (incWords.includes(low)) {
          return (
            <mark key={i} className="bg-emerald-100 text-emerald-900 rounded px-0.5 font-medium">
              {part}
            </mark>
          );
        }
        return <React.Fragment key={i}>{part}</React.Fragment>;
      })}
    </p>
  );
}

// ============================================================================
// UTILITY: PARSING BATCH DI ABSTRACT
// ============================================================================
function parseBatchAbstracts(rawText) {
  if (!rawText || !rawText.trim()) return [];
  const blocks = rawText.includes('---')
    ? rawText.split(/\n\s*---+\s*\n/)
    : rawText.split(/\n\s*\n+/);
  return blocks
    .map((block) => block.trim())
    .filter((block) => block.length >= 15)
    .map((block, idx) => {
      const lines = block
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const yearMatch = block.match(/\b(19|20)\d{2}\b/);
      const year = yearMatch ? yearMatch[0] : '';

      let title = lines[0] || `Studio incollato #${idx + 1}`;
      let abstract = lines.length > 1 ? lines.slice(1).join(' ') : block;

      // Supporto semplice per prefissi stile PubMed/RIS (TI - / AB - / Titolo:)
      const tiLine = lines.find((l) => /^(TI\s*-|Title:|Titolo:)/i.test(l));
      if (tiLine) title = tiLine.replace(/^(TI\s*-|Title:|Titolo:)\s*/i, '').trim();
      const abLine = lines.find((l) => /^(AB\s*-|Abstract:)/i.test(l));
      if (abLine) abstract = abLine.replace(/^(AB\s*-|Abstract:)\s*/i, '').trim();

      return {
        tempId: `batch-${idx}-${Date.now()}`,
        title: title.slice(0, 260),
        authors: '',
        year,
        journal: '',
        doi: '',
        pmid: '',
        abstract,
      };
    });
}

// ============================================================================
// MOTORE DI VALUTAZIONE AUTOMATICA (Euristica Parole Chiave + Gemini AI)
// ============================================================================
function evaluateStudyHeuristic(study, criteria) {
  const fullText = `${study.title || ''} ${study.abstract || ''}`.toLowerCase();
  const includeCriteria = criteria.filter((c) => c.type === 'include');
  const excludeCriteria = criteria.filter((c) => c.type === 'exclude');

  const checklist = [];
  let includeHits = 0;
  let excludeHits = 0;
  const matchedExcludeReasons = [];

  includeCriteria.forEach((c) => {
    const kws = (c.keywords || '')
      .split(',')
      .map((w) => w.trim().toLowerCase())
      .filter((w) => w.length >= 2);
    const found = kws.filter((w) => fullText.includes(w));
    if (found.length > 0) {
      includeHits++;
      checklist.push({
        code: c.code,
        type: 'include',
        label: c.label,
        status: 'soddisfatto',
        note: `Parole chiave trovate: ${found.join(', ')}`,
      });
    } else {
      checklist.push({
        code: c.code,
        type: 'include',
        label: c.label,
        status: 'non_chiaro',
        note: 'Nessuna corrispondenza esplicita rilevata nel testo.',
      });
    }
  });

  excludeCriteria.forEach((c) => {
    const kws = (c.keywords || '')
      .split(',')
      .map((w) => w.trim().toLowerCase())
      .filter((w) => w.length >= 2);
    const found = kws.filter((w) => fullText.includes(w));
    if (found.length > 0) {
      excludeHits++;
      matchedExcludeReasons.push(`${c.code}: ${c.label}`);
      checklist.push({
        code: c.code,
        type: 'exclude',
        label: c.label,
        status: 'non_soddisfatto',
        note: `Possibile criterio di esclusione rilevato (${found.join(', ')})`,
      });
    } else {
      checklist.push({
        code: c.code,
        type: 'exclude',
        label: c.label,
        status: 'soddisfatto',
        note: 'Nessun indicatore di esclusione rilevato.',
      });
    }
  });

  let decisione = 'forse';
  let confidenza = 55;
  let motivazione = '';

  const excludeRatio = excludeCriteria.length ? excludeHits / excludeCriteria.length : 0;
  const includeRatio = includeCriteria.length ? includeHits / includeCriteria.length : 0;

  if (excludeHits >= 2 || (excludeHits >= 1 && includeHits <= 2)) {
    decisione = 'escludi';
    confidenza = Math.min(92, 62 + excludeHits * 11);
    motivazione = `L'analisi euristica ha rilevato ${excludeHits} indicatori di esclusione (${matchedExcludeReasons.slice(0, 2).join('; ')}). Si consiglia la verifica manuale per confermare l'esclusione.`;
  } else if (excludeHits === 0 && (includeHits >= 3 || includeRatio >= 0.6)) {
    decisione = 'includi';
    confidenza = Math.min(90, 58 + includeHits * 7);
    motivazione = `L'abstract soddisfa ${includeHits} su ${includeCriteria.length} criteri di inclusione senza indicatori di esclusione rilevati.`;
  } else if (includeHits >= 4 && excludeHits <= 1) {
    decisione = 'includi';
    confidenza = 68;
    motivazione = `Forte corrispondenza sui criteri di inclusione (${includeHits}/${includeCriteria.length}), con un solo potenziale alert di esclusione da verificare manualmente.`;
  } else {
    decisione = 'forse';
    confidenza = 50;
    motivazione = `Risultati misti dall'analisi per parole chiave (${includeHits}/${includeCriteria.length} inclusione, ${excludeHits}/${excludeCriteria.length} esclusione). È necessaria una lettura critica da parte del revisore.`;
  }

  return {
    decisione, // 'includi' | 'escludi' | 'forse'
    confidenza,
    motivazione,
    motiviEsclusione: matchedExcludeReasons,
    checklist,
    method: 'Analisi Parole Chiave',
    evaluatedAt: Date.now(),
  };
}

async function evaluateStudyWithGemini(study, criteria) {
  const apiKey =
    (typeof import.meta !== 'undefined' && import.meta.env?.VITE_GEMINI_API_KEY) ||
    '';
  if (!apiKey) {
    return evaluateStudyHeuristic(study, criteria);
  }
  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=${apiKey}`;

  const incList = criteria
    .filter((c) => c.type === 'include')
    .map((c) => `- ${c.code}: ${c.label}`)
    .join('\n');
  const excList = criteria
    .filter((c) => c.type === 'exclude')
    .map((c) => `- ${c.code}: ${c.label}`)
    .join('\n');

  const prompt = `Sei un assistente esperto in revisioni sistematiche della letteratura scientifica in ambito infermieristico e geriatrico.
Valuta il seguente studio rispetto ai criteri di inclusione ed esclusione forniti.

CRITERI DI INCLUSIONE:
${incList}

CRITERI DI ESCLUSIONE:
${excList}

STUDIO DA VALUTARE:
Titolo: ${study.title || 'N/D'}
Abstract: ${study.abstract || 'N/D'}

Rispondi esclusivamente in italiano seguendo lo schema JSON richiesto.`;

  const payload = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          decisione: { type: 'STRING', enum: ['includi', 'escludi', 'forse'] },
          confidenza: { type: 'INTEGER' },
          motivazione: { type: 'STRING' },
          motiviEsclusione: {
            type: 'ARRAY',
            items: { type: 'STRING' },
          },
          checklist: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                code: { type: 'STRING' },
                type: { type: 'STRING', enum: ['include', 'exclude'] },
                label: { type: 'STRING' },
                status: {
                  type: 'STRING',
                  enum: ['soddisfatto', 'non_soddisfatto', 'non_chiaro'],
                },
                note: { type: 'STRING' },
              },
              required: ['code', 'type', 'label', 'status', 'note'],
            },
          },
        },
        required: ['decisione', 'confidenza', 'motivazione', 'motiviEsclusione', 'checklist'],
      },
    },
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      const rawText = result?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) throw new Error('Risposta vuota da Gemini');
      const parsed = JSON.parse(rawText);
      return {
        decisione: ['includi', 'escludi', 'forse'].includes(parsed.decisione)
          ? parsed.decisione
          : 'forse',
        confidenza: Math.max(0, Math.min(100, Number(parsed.confidenza) || 50)),
        motivazione: parsed.motivazione || '',
        motiviEsclusione: Array.isArray(parsed.motiviEsclusione) ? parsed.motiviEsclusione : [],
        checklist: Array.isArray(parsed.checklist) ? parsed.checklist : [],
        method: 'AI Gemini',
        evaluatedAt: Date.now(),
      };
    } catch (err) {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      return evaluateStudyHeuristic(study, criteria);
    }
  }
  return evaluateStudyHeuristic(study, criteria);
}

// ============================================================================
// COMPONENTE PRINCIPALE
// ============================================================================
export default function App() {
  // Stato autenticazione Firebase
  const [user, setUser] = useState(null);
  const [dbConnected, setDbConnected] = useState(false);

  // Stato profili revisore (per il team)
  const [profiles] = useState([
    { id: 'rev-1', name: 'Revisore 1' },
    { id: 'rev-2', name: 'Revisore 2' },
    { id: 'rev-3', name: 'Revisore 3' },
  ]);
  const [currentReviewerId, setCurrentReviewerId] = useState('rev-1');

  // Stato dati (sincronizzati con Firestore)
  const [studies, setStudies] = useState([
    {
      id: 'st-1',
      title: 'Nurse-led self-care support training in older adults (≥65 years) in community care',
      authors: 'Rossi M., Bianchi L.',
      year: '2025',
      journal: 'Journal of Geriatric Nursing',
      doi: '10.1000/jgn.2025.001',
      pmid: '40123456',
      abstract:
        'A primary mixed methods study evaluating a structured training program for nurses on self-care support and self-management support for patients aged ≥65 years in community and home care settings. Results show clear empirical evidence of improved nurse competence.',
    },
    {
      id: 'st-2',
      title: 'Systematic review protocol of educational interventions for nursing students',
      authors: 'Verdi A., Neri P.',
      year: '2024',
      journal: 'BMJ Open',
      doi: '10.1000/bmj.2024.002',
      pmid: '40123457',
      abstract:
        'This protocol describes a systematic review focused exclusively on undergraduate nursing students without empirical evaluation results.',
    },
  ]);
  const [criteria] = useState([
    {
      id: 'c-inc-1',
      code: 'I1',
      type: 'include',
      label: 'Formazione finalizzata al self-care support e self-management support',
      keywords:
        'self-care, self-management, self care, self management, training, education, program, workshop, curriculum, formazione, corso, coaching, empowerment',
    },
    {
      id: 'c-inc-2',
      code: 'I2',
      type: 'include',
      label: 'Studi primari (qualitativi, quantitativi e mixed methods)',
      keywords:
        'primary, mixed methods, mixed-method, qualitative, quantitative, rct, randomized, trial, cohort, cross-sectional, quasi-experimental, interview, focus group, survey, osservazionale, qualitativo, quantitativo, sperimentale',
    },
    {
      id: 'c-inc-3',
      code: 'I3',
      type: 'include',
      label: 'Assistenza a persone ≥ 65 anni',
      keywords:
        '65, older adults, older people, elderly, geriatric, geriatr, aged, seniors, frail, aging, ageing, anziani, over 65, geriatrica',
    },
    {
      id: 'c-inc-4',
      code: 'I4',
      type: 'include',
      label: 'Evidenze empiriche chiaramente riportate nei Results/Findings',
      keywords:
        'results, findings, outcomes, significant, improved, improvement, effectiveness, efficacy, p <, p=, mean, score, themes, risultati, evidenze, efficacia, miglioramento',
    },
    {
      id: 'c-inc-5',
      code: 'I5',
      type: 'include',
      label: 'Tutti i setting assistenziali (ospedale, territorio, domicilio, residenzialità, ecc.)',
      keywords:
        'hospital, community, home care, home-based, nursing home, residential, long-term care, clinic, primary care, outpatient, inpatient, setting, ospedale, territorio, domicilio, rsa, residenziale, ambulatoriale',
    },
    {
      id: 'c-exc-1',
      code: 'E1',
      type: 'exclude',
      label: 'Revisioni, editoriali, commenti, linee guida o protocolli',
      keywords:
        'systematic review, scoping review, integrative review, literature review, meta-analysis, meta analysis, narrative review, editorial, commentary, guideline, protocol, study protocol, revisione sistematica, editoriale, linee guida, protocollo',
    },
    {
      id: 'c-exc-2',
      code: 'E2',
      type: 'exclude',
      label: 'Studi rivolti esclusivamente a studenti di infermieristica (formazione pre-abilitante)',
      keywords:
        'nursing student, nursing students, undergraduate, pre-licensure, prelicensure, pre-registration, bachelor student, studenti di infermieristica, pre-abilitante',
    },
    {
      id: 'c-exc-3',
      code: 'E3',
      type: 'exclude',
      label: 'Formazione multi-professionale senza risultati specifici per gli infermieri',
      keywords:
        'interprofessional, multidisciplinary, multiprofessional, allied health, multi-professionale, multidisciplinare',
    },
    {
      id: 'c-exc-4',
      code: 'E4',
      type: 'exclude',
      label: 'Interventi di educazione terapeutica rivolti esclusivamente agli assistiti',
      keywords:
        'patient education only, patients only, educazione terapeutica rivolta esclusivamente ai pazienti, solely for patients',
    },
    {
      id: 'c-exc-5',
      code: 'E5',
      type: 'exclude',
      label: 'Studi senza una descrizione chiara del programma formativo o privi di valutazione empirica',
      keywords:
        'no empirical, without evaluation, narrative description only, senza valutazione empirica, senza dati empirici',
    },
    {
      id: 'c-exc-6',
      code: 'E6',
      type: 'exclude',
      label: 'Popolazioni non geriatriche o non separabili per età (≥ 65 anni)',
      keywords:
        'pediatric, paediatric, children, adolescents, young adults, <65, under 65, non-geriatric, pediatrico, bambini, adolescenti, giovani adulti',
    },
  ]);
  const [decisions, setDecisions] = useState([]);
  const [finalDecisions] = useState({});
  const [autoEvaluations, setAutoEvaluations] = useState({});

  // Stato interfaccia locale
  const [activeTab, setActiveTab] = useState('screening'); // dashboard | screening | paste | autoEval | studies | criteria | conflicts | export
  const [toast, setToast] = useState(null);

  // Stato specifico per Screening (stile Rayyan)
  const [currentStudyIndex, setCurrentStudyIndex] = useState(0);
  const [screeningFilter, setScreeningFilter] = useState('all'); // all | unscreened | include | exclude | maybe | conflict
  const [screeningSearch, setScreeningSearch] = useState('');
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [draftNotes, setDraftNotes] = useState('');
  const [showAiSuggestions, setShowAiSuggestions] = useState(true);
  const [aiLoadingStudyId, setAiLoadingStudyId] = useState(null);
  const [aiChecklistExpanded, setAiChecklistExpanded] = useState(false);

  // Stato Incolla Abstract
  const [pasteMode, setPasteMode] = useState('single'); // 'single' | 'batch'
  const [pasteSingle, setPasteSingle] = useState({
    title: '',
    authors: '',
    year: '',
    journal: '',
    doi: '',
    pmid: '',
    abstract: '',
  });
  const [pasteBatchRaw, setPasteBatchRaw] = useState('');
  const [pasteBatchPreview, setPasteBatchPreview] = useState([]);

  // Stato valutazione batch AI
  const [batchEvaluating, setBatchEvaluating] = useState(false);
  const [batchProgress, setBatchProgress] = useState({ done: 0, total: 0 });
  const [pasteSingleAiResult, setPasteSingleAiResult] = useState(null);
  const [pasteSingleAiLoading, setPasteSingleAiLoading] = useState(false);
  const [pasteBatchAutoEval, setPasteBatchAutoEval] = useState('heuristic');

  // 1) Autenticazione anonima su Firebase (progetto sciscreen-team)
  useEffect(() => {
    const initAuth = async () => {
      try {
        await signInAnonymously(auth);
      } catch (err) {
        if (err?.code === 'auth/configuration-not-found') {
          console.warn(
            'Firebase Authentication anonimo non ancora attivato nella console. Continuo in modalità locale/Firestore pubblico.'
          );
        } else {
          console.error('Errore autenticazione Firebase:', err);
        }
      }
    };
    initAuth();
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      setUser(u);
    });
    return () => unsubscribe();
  }, []);

  // 2) Sincronizzazione in tempo reale con Firestore
  useEffect(() => {
    const studiesRef = collection(db, 'artifacts', appId, 'public', 'data', 'studies');
    const decisionsRef = collection(db, 'artifacts', appId, 'public', 'data', 'decisions');
    const autoEvalRef = collection(db, 'artifacts', appId, 'public', 'data', 'autoEvaluations');

    const unsubStudies = onSnapshot(
      studiesRef,
      (snap) => {
        setDbConnected(true);
        if (!snap.empty) {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...d.data() }))
            .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
          setStudies(list);
        }
      },
      (err) => {
        setDbConnected(false);
        if (err?.code === 'permission-denied') {
          console.warn('Firestore: permessi insufficienti su studies. Verifica le Regole nella Console Firebase.');
        } else {
          console.error('Errore lettura studi Firestore:', err);
        }
      }
    );

    const unsubDecisions = onSnapshot(
      decisionsRef,
      (snap) => {
        const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setDecisions(list);
      },
      (err) => {
        if (err?.code === 'permission-denied') {
          console.warn('Firestore: permessi insufficienti su decisions.');
        } else {
          console.error('Errore lettura decisioni Firestore:', err);
        }
      }
    );

    const unsubAutoEval = onSnapshot(
      autoEvalRef,
      (snap) => {
        const map = {};
        snap.docs.forEach((d) => {
          map[d.id] = d.data();
        });
        setAutoEvaluations(map);
      },
      (err) => {
        if (err?.code === 'permission-denied') {
          console.warn('Firestore: permessi insufficienti su autoEvaluations.');
        } else {
          console.error('Errore lettura valutazioni AI Firestore:', err);
        }
      }
    );

    return () => {
      unsubStudies();
      unsubDecisions();
      unsubAutoEval();
    };
  }, [user]);

  const showToast = (message, type = 'info') => {
    setToast({ message: String(message), type });
    setTimeout(() => setToast(null), 3000);
  };

  const decisionsByStudy = useMemo(() => {
    const map = {};
    decisions.forEach((d) => {
      if (!map[d.studyId]) map[d.studyId] = {};
      map[d.studyId][d.reviewerId] = d;
    });
    return map;
  }, [decisions]);

  const computeStudyStatus = (studyId, decs = {}, fin = null) => {
    if (fin?.decision) {
      return {
        status: fin.decision,
        label:
          fin.decision === 'include'
            ? 'Incluso'
            : fin.decision === 'exclude'
            ? 'Escluso'
            : 'Da verificare',
      };
    }
    const vals = Object.values(decs || {});
    if (vals.length === 0) return { status: 'unscreened', label: 'Non valutato' };
    const unique = Array.from(new Set(vals.map((v) => v.decision)));
    if (unique.length > 1) return { status: 'conflict', label: 'Conflitto' };
    const d = unique[0];
    return {
      status: d,
      label: d === 'include' ? 'Incluso' : d === 'exclude' ? 'Escluso' : 'Da verificare',
    };
  };

  const stats = useMemo(() => {
    let unscreened = 0;
    let included = 0;
    let excluded = 0;
    let maybe = 0;
    let conflict = 0;
    studies.forEach((s) => {
      const st = computeStudyStatus(s.id, decisionsByStudy[s.id], finalDecisions[s.id]);
      if (st.status === 'unscreened') unscreened++;
      else if (st.status === 'include') included++;
      else if (st.status === 'exclude') excluded++;
      else if (st.status === 'maybe') maybe++;
      else if (st.status === 'conflict') conflict++;
    });
    const screened = studies.length - unscreened;
    return { total: studies.length, screened, unscreened, included, excluded, maybe, conflict };
  }, [studies, decisionsByStudy, finalDecisions]);

  const filteredStudies = useMemo(() => {
    const q = screeningSearch.trim().toLowerCase();
    return studies.filter((s) => {
      const st = computeStudyStatus(s.id, decisionsByStudy[s.id], finalDecisions[s.id]);
      const matchFilter = screeningFilter === 'all' || st.status === screeningFilter;
      const matchSearch =
        !q ||
        (s.title || '').toLowerCase().includes(q) ||
        (s.abstract || '').toLowerCase().includes(q) ||
        (s.authors || '').toLowerCase().includes(q);
      return matchFilter && matchSearch;
    });
  }, [studies, decisionsByStudy, finalDecisions, screeningFilter, screeningSearch]);

  const currentStudy = studies[currentStudyIndex] || studies[0] || null;

  const selectStudyById = (studyId) => {
    const idx = studies.findIndex((s) => s.id === studyId);
    if (idx !== -1) {
      setCurrentStudyIndex(idx);
      const existing = decisionsByStudy[studyId]?.[currentReviewerId];
      setDraftNotes(existing?.notes || '');
    }
  };

  const goToRelativeStudy = (delta) => {
    if (studies.length <= 1) return;
    const nextIdx = (currentStudyIndex + delta + studies.length) % studies.length;
    setCurrentStudyIndex(nextIdx);
    const nextStudy = studies[nextIdx];
    const existing = decisionsByStudy[nextStudy?.id]?.[currentReviewerId];
    setDraftNotes(existing?.notes || '');
  };

  const saveDecision = async (decision, reasons = [], notes = '', shouldAdvance = false) => {
    if (!currentStudy) return;
    const reviewer = profiles.find((p) => p.id === currentReviewerId) || profiles[0];
    const decId = `dec-${currentStudy.id}-${reviewer.id}`;
    const newDec = {
      id: decId,
      studyId: currentStudy.id,
      reviewerId: reviewer.id,
      reviewerName: reviewer.name,
      decision,
      reasons,
      notes,
      updatedAt: Date.now(),
    };
    setDecisions((prev) => [
      ...prev.filter((d) => !(d.studyId === currentStudy.id && d.reviewerId === reviewer.id)),
      newDec,
    ]);
    if (user) {
      try {
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'decisions', decId), newDec);
      } catch (err) {
        console.error('Errore salvataggio decisione:', err);
      }
    }
    showToast(`Decisione salvata (${reviewer.name}): ${decision.toUpperCase()}`, 'success');
    if (shouldAdvance && studies.length > 1) {
      setTimeout(() => goToRelativeStudy(1), 120);
    }
  };

  // Scorciatoie da tastiera stile Rayyan nello Screening
  useEffect(() => {
    if (activeTab !== 'screening') return;
    const onKeyDown = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      const k = e.key.toLowerCase();
      if (k === 'i') {
        e.preventDefault();
        saveDecision('include', [], draftNotes, autoAdvance);
      } else if (k === 'e') {
        e.preventDefault();
        saveDecision('exclude', [], draftNotes, autoAdvance);
      } else if (k === 'm') {
        e.preventDefault();
        saveDecision('maybe', [], draftNotes, autoAdvance);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goToRelativeStudy(1);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToRelativeStudy(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, currentStudyIndex, studies, draftNotes, autoAdvance, currentReviewerId]);

  const handleSavePastedSingle = async (goToScreening = false) => {
    if (!pasteSingle.title.trim() && !pasteSingle.abstract.trim()) {
      showToast('Inserisci almeno il titolo o il testo dell’abstract.', 'error');
      return;
    }
    const newId = `st-${Date.now()}`;
    const title =
      pasteSingle.title.trim() ||
      pasteSingle.abstract.trim().split(/[.!?]\s+/)[0].slice(0, 140) ||
      'Studio senza titolo';
    const newStudy = {
      id: newId,
      ...pasteSingle,
      title,
      abstract: pasteSingle.abstract.trim(),
      createdAt: Date.now(),
    };
    setStudies((prev) => [newStudy, ...prev]);
    if (user) {
      try {
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'studies', newId), newStudy);
        if (pasteSingleAiResult) {
          await setDoc(
            doc(db, 'artifacts', appId, 'public', 'data', 'autoEvaluations', newId),
            pasteSingleAiResult
          );
        }
      } catch (err) {
        console.error('Errore salvataggio studio su Firestore:', err);
      }
    }
    if (pasteSingleAiResult) {
      setAutoEvaluations((prev) => ({ ...prev, [newId]: pasteSingleAiResult }));
    }
    setPasteSingle({
      title: '',
      authors: '',
      year: '',
      journal: '',
      doi: '',
      pmid: '',
      abstract: '',
    });
    setPasteSingleAiResult(null);
    showToast('Studio salvato correttamente!', 'success');
    if (goToScreening) {
      setCurrentStudyIndex(0);
      setActiveTab('screening');
    }
    return newId;
  };

  const handleAnalyzeSinglePaste = async () => {
    if (!pasteSingle.title.trim() && !pasteSingle.abstract.trim()) {
      showToast('Incolla almeno il titolo o l’abstract prima di analizzare.', 'error');
      return;
    }
    setPasteSingleAiLoading(true);
    try {
      const res = await evaluateStudyWithGemini(pasteSingle, criteria);
      setPasteSingleAiResult(res);
      showToast(`Valutazione completata (${res.method})`, 'success');
    } catch (err) {
      const fallback = evaluateStudyHeuristic(pasteSingle, criteria);
      setPasteSingleAiResult(fallback);
      showToast('Fallback locale applicato: Analisi Parole Chiave', 'info');
    } finally {
      setPasteSingleAiLoading(false);
    }
  };

  const handleEvaluateStudy = async (study) => {
    if (!study) return;
    setAiLoadingStudyId(study.id);
    try {
      const res = await evaluateStudyWithGemini(study, criteria);
      setAutoEvaluations((prev) => ({ ...prev, [study.id]: res }));
      if (user) {
        await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'autoEvaluations', study.id), res);
      }
      showToast(`Valutazione salvata (${res.method}): ${res.decisione.toUpperCase()}`, 'success');
    } catch (err) {
      const fallback = evaluateStudyHeuristic(study, criteria);
      setAutoEvaluations((prev) => ({ ...prev, [study.id]: fallback }));
      showToast('Valutazione euristica locale completata.', 'info');
    } finally {
      setAiLoadingStudyId(null);
    }
  };

  const handleApplyAiSuggestion = (aiEval) => {
    if (!aiEval) return;
    const mappedDecision =
      aiEval.decisione === 'includi'
        ? 'include'
        : aiEval.decisione === 'escludi'
        ? 'exclude'
        : 'maybe';
    const noteText = draftNotes
      ? draftNotes
      : `[Suggerimento ${aiEval.method} ${aiEval.confidenza}%] ${aiEval.motivazione}`;
    setDraftNotes(noteText);
    saveDecision(mappedDecision, mappedDecision === 'exclude' ? aiEval.motiviEsclusione || [] : [], noteText);
  };

  const handleBatchEvaluateAll = async (mode = 'ai') => {
    if (batchEvaluating) return;
    const targets = studies.filter((s) => !autoEvaluations[s.id]);
    if (targets.length === 0) {
      showToast('Tutti gli studi risultano già valutati.', 'info');
      return;
    }
    setBatchEvaluating(true);
    setBatchProgress({ done: 0, total: targets.length });
    for (let i = 0; i < targets.length; i++) {
      const s = targets[i];
      const res =
        mode === 'ai'
          ? await evaluateStudyWithGemini(s, criteria)
          : evaluateStudyHeuristic(s, criteria);
      setAutoEvaluations((prev) => ({ ...prev, [s.id]: res }));
      setBatchProgress({ done: i + 1, total: targets.length });
    }
    setBatchEvaluating(false);
    showToast(`Valutazione completata per ${targets.length} studi.`, 'success');
  };

  const handleAnalyzeBatch = () => {
    const parsed = parseBatchAbstracts(pasteBatchRaw);
    setPasteBatchPreview(parsed);
    if (parsed.length === 0) {
      showToast('Nessun abstract valido rilevato. Separa i blocchi con "---" o riga vuota.', 'error');
    } else {
      showToast(`${parsed.length} studi pronti per essere importati.`, 'info');
    }
  };

  const handleSavePastedBatch = async () => {
    if (pasteBatchPreview.length === 0) return;
    const now = Date.now();
    const newStudies = pasteBatchPreview.map((item, idx) => ({
      id: `st-${now}-${idx}`,
      title: item.title,
      authors: item.authors || '',
      year: item.year || '',
      journal: item.journal || '',
      doi: item.doi || '',
      pmid: item.pmid || '',
      abstract: item.abstract || '',
      createdAt: now - idx,
    }));

    setStudies((prev) => [...newStudies, ...prev]);

    for (const st of newStudies) {
      if (user) {
        try {
          await setDoc(doc(db, 'artifacts', appId, 'public', 'data', 'studies', st.id), st);
        } catch (err) {
          console.error('Errore salvataggio batch su Firestore:', err);
        }
      }
      if (pasteBatchAutoEval !== 'none') {
        const res =
          pasteBatchAutoEval === 'ai'
            ? await evaluateStudyWithGemini(st, criteria)
            : evaluateStudyHeuristic(st, criteria);
        setAutoEvaluations((prev) => ({ ...prev, [st.id]: res }));
        if (user) {
          try {
            await setDoc(
              doc(db, 'artifacts', appId, 'public', 'data', 'autoEvaluations', st.id),
              res
            );
          } catch (err) {
            console.error('Errore salvataggio valutazione batch su Firestore:', err);
          }
        }
      }
    }

    setPasteBatchRaw('');
    setPasteBatchPreview([]);
    showToast(`${newStudies.length} studi importati correttamente!`, 'success');
    setActiveTab('autoEval');
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Notifica Toast */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 px-4 py-3 rounded-xl shadow-lg text-sm font-semibold text-white transition ${
            toast.type === 'error'
              ? 'bg-rose-600'
              : toast.type === 'success'
              ? 'bg-emerald-600'
              : 'bg-slate-800'
          }`}
        >
          {toast.message}
        </div>
      )}

      {/* Barra laterale / Header */}
      <aside className="w-full lg:w-64 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 p-4 flex flex-col gap-4 shrink-0">
        <div className="flex items-center justify-between lg:flex-col lg:items-start gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center font-extrabold text-sm shadow-sm">
              SS
            </div>
            <div>
              <h1 className="text-base font-extrabold text-slate-900 leading-tight">SciScreen</h1>
              <p className="text-[11px] text-slate-500">Screening Collaborativo</p>
            </div>
          </div>
          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border ${
              dbConnected
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-amber-50 text-amber-700 border-amber-200'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                dbConnected ? 'bg-emerald-500' : 'bg-amber-500'
              }`}
            />
            {dbConnected ? 'Cloud Sync' : 'Locale'}
          </span>
        </div>

        {/* Profilo Revisore */}
        <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-1">
          <label className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
            <Users className="w-3.5 h-3.5" />
            Profilo Revisore
          </label>
          <select
            value={currentReviewerId}
            onChange={(e) => setCurrentReviewerId(e.target.value)}
            className="w-full text-xs font-semibold bg-white border border-slate-300 rounded-lg px-2.5 py-1.5 outline-none focus:ring-2 focus:ring-indigo-500"
          >
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>

        {/* Navigazione */}
        <nav className="flex lg:flex-col gap-1 overflow-x-auto pb-1 lg:pb-0">
          {[
            { id: 'screening', label: 'Screening', icon: FileSearch },
            { id: 'autoEval', label: 'Valutazione AI', icon: Bot },
            { id: 'paste', label: 'Incolla Abstract', icon: ClipboardPaste },
          ].map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm font-semibold transition whitespace-nowrap ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>

        {/* Riepilogo rapido */}
        <div className="hidden lg:grid grid-cols-2 gap-2 mt-auto pt-4 border-t border-slate-100 text-center">
          <div className="bg-slate-50 rounded-xl p-2 border border-slate-200/70">
            <p className="text-lg font-extrabold text-slate-900">{stats.total}</p>
            <p className="text-[10px] font-semibold text-slate-500 uppercase">Studi</p>
          </div>
          <div className="bg-emerald-50 rounded-xl p-2 border border-emerald-200/70">
            <p className="text-lg font-extrabold text-emerald-700">{stats.included}</p>
            <p className="text-[10px] font-semibold text-emerald-600 uppercase">Inclusi</p>
          </div>
        </div>
      </aside>

      {/* Contenuto principale */}
      <main className="flex-1 p-4 sm:p-6 lg:p-8 overflow-y-auto max-w-7xl w-full mx-auto">
        {/* ================= VISTA: SCREENING (STILE RAYYAN) ================= */}
        {activeTab === 'screening' && currentStudy && (
          <div className="space-y-4">
            {/* Barra di avanzamento stile Rayyan */}
            <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex-1 space-y-1.5">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                  <span>Progresso Screening</span>
                  <span>
                    {stats.screened} / {stats.total} studi valutati (
                    {stats.total ? Math.round((stats.screened / stats.total) * 100) : 0}%)
                  </span>
                </div>
                <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden flex">
                  <div
                    className="h-full bg-emerald-500 transition-all"
                    style={{ width: `${stats.total ? (stats.included / stats.total) * 100 : 0}%` }}
                  />
                  <div
                    className="h-full bg-amber-400 transition-all"
                    style={{ width: `${stats.total ? (stats.maybe / stats.total) * 100 : 0}%` }}
                  />
                  <div
                    className="h-full bg-rose-500 transition-all"
                    style={{ width: `${stats.total ? (stats.excluded / stats.total) * 100 : 0}%` }}
                  />
                  <div
                    className="h-full bg-purple-500 transition-all"
                    style={{ width: `${stats.total ? (stats.conflict / stats.total) * 100 : 0}%` }}
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={autoAdvance}
                  onChange={(e) => setAutoAdvance(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                Avanza al prossimo studio
              </label>
            </div>

            {/* Layout a 2 colonne stile Rayyan */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
              {/* Colonna sinistra: Filtri e lista studi */}
              <div className="xl:col-span-4 bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden flex flex-col">
                <div className="p-3 border-b border-slate-100 space-y-2.5">
                  <input
                    type="text"
                    value={screeningSearch}
                    onChange={(e) => setScreeningSearch(e.target.value)}
                    placeholder="Cerca per titolo, autore o parola..."
                    className="w-full text-xs border border-slate-300 rounded-xl px-3 py-2 outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { id: 'all', label: `Tutti (${stats.total})` },
                      { id: 'unscreened', label: `Attesa (${stats.unscreened})` },
                      { id: 'include', label: `Inclusi (${stats.included})` },
                      { id: 'maybe', label: `Verifica (${stats.maybe})` },
                      { id: 'exclude', label: `Esclusi (${stats.excluded})` },
                      { id: 'conflict', label: `Conflitti (${stats.conflict})` },
                    ].map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setScreeningFilter(f.id)}
                        className={`text-[11px] font-semibold px-2.5 py-1 rounded-full border transition ${
                          screeningFilter === f.id
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="divide-y divide-slate-100 max-h-[540px] overflow-y-auto">
                  {filteredStudies.length === 0 ? (
                    <p className="p-4 text-xs text-slate-400 italic text-center">
                      Nessuno studio corrisponde al filtro selezionato.
                    </p>
                  ) : (
                    filteredStudies.map((s) => {
                      const active = s.id === currentStudy.id;
                      const st = computeStudyStatus(
                        s.id,
                        decisionsByStudy[s.id],
                        finalDecisions[s.id]
                      );
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => selectStudyById(s.id)}
                          className={`w-full text-left p-3.5 transition hover:bg-slate-50 ${
                            active
                              ? 'bg-indigo-50/70 border-l-4 border-indigo-600'
                              : 'border-l-4 border-transparent'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <p className="text-xs font-bold text-slate-900 line-clamp-2 leading-snug">
                              {s.title}
                            </p>
                            <span
                              className={`shrink-0 w-2.5 h-2.5 rounded-full mt-1 ${
                                st.status === 'include'
                                  ? 'bg-emerald-500'
                                  : st.status === 'exclude'
                                  ? 'bg-rose-500'
                                  : st.status === 'maybe'
                                  ? 'bg-amber-400'
                                  : st.status === 'conflict'
                                  ? 'bg-purple-500'
                                  : 'bg-slate-300'
                              }`}
                              title={st.label}
                            />
                          </div>
                          <p className="text-[11px] text-slate-500 mt-1 line-clamp-1">
                            {s.authors || 'Autore N/D'} {s.year ? `• ${s.year}` : ''}
                          </p>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Colonna destra: Dettaglio studio e bottoni rapidi */}
              <div className="xl:col-span-8 bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                  <div className="space-y-1">
                    <h3 className="text-lg font-bold text-slate-900 leading-snug">
                      {currentStudy.title}
                    </h3>
                    <p className="text-xs text-slate-500">
                      {currentStudy.authors} {currentStudy.year ? `• ${currentStudy.year}` : ''}{' '}
                      {currentStudy.journal ? `• ${currentStudy.journal}` : ''}
                    </p>
                  </div>
                  <StatusBadge
                    {...computeStudyStatus(
                      currentStudy.id,
                      decisionsByStudy[currentStudy.id],
                      finalDecisions[currentStudy.id]
                    )}
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Abstract
                    </h4>
                    <div className="flex items-center gap-3 text-[11px] text-slate-500">
                      <span className="flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded bg-emerald-200 border border-emerald-400"></span>
                        Inclusione
                      </span>
                      <span className="flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded bg-rose-200 border border-rose-400"></span>
                        Esclusione
                      </span>
                    </div>
                  </div>
                  <HighlightedAbstract text={currentStudy.abstract} criteria={criteria} />
                </div>

                {/* PULSANTI DI VALUTAZIONE MANUALE STILE RAYYAN */}
                <div className="pt-3 border-t border-slate-100 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                      Decisione ({profiles.find((p) => p.id === currentReviewerId)?.name})
                    </span>
                    {studies.length > 1 && (
                      <div className="flex items-center gap-1.5 text-xs">
                        <button
                          type="button"
                          onClick={() => goToRelativeStudy(-1)}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 font-medium"
                        >
                          ← Precedente
                        </button>
                        <span className="text-slate-500 font-medium px-1">
                          {currentStudyIndex + 1} / {studies.length}
                        </span>
                        <button
                          type="button"
                          onClick={() => goToRelativeStudy(1)}
                          className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 font-medium"
                        >
                          Successivo →
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2.5">
                    <button
                      type="button"
                      onClick={() => saveDecision('include', [], draftNotes, autoAdvance)}
                      className="inline-flex items-center justify-center gap-2 text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-3 rounded-xl transition shadow-sm"
                    >
                      <span>✓ Includi</span>
                      <kbd className="hidden sm:inline-block text-[10px] bg-emerald-700/80 px-1.5 py-0.5 rounded font-mono">
                        I
                      </kbd>
                    </button>
                    <button
                      type="button"
                      onClick={() => saveDecision('maybe', [], draftNotes, autoAdvance)}
                      className="inline-flex items-center justify-center gap-2 text-sm font-bold bg-amber-500 hover:bg-amber-600 text-white px-4 py-3 rounded-xl transition shadow-sm"
                    >
                      <span>? Verifica</span>
                      <kbd className="hidden sm:inline-block text-[10px] bg-amber-600/80 px-1.5 py-0.5 rounded font-mono">
                        M
                      </kbd>
                    </button>
                    <button
                      type="button"
                      onClick={() => saveDecision('exclude', [], draftNotes, autoAdvance)}
                      className="inline-flex items-center justify-center gap-2 text-sm font-bold bg-rose-600 hover:bg-rose-700 text-white px-4 py-3 rounded-xl transition shadow-sm"
                    >
                      <span>✕ Escludi</span>
                      <kbd className="hidden sm:inline-block text-[10px] bg-rose-700/80 px-1.5 py-0.5 rounded font-mono">
                        E
                      </kbd>
                    </button>
                  </div>

                  <textarea
                    rows={2}
                    value={draftNotes}
                    onChange={(e) => setDraftNotes(e.target.value)}
                    placeholder="Note opzionali del revisore (es. motivo di esclusione)..."
                    className="w-full text-xs border border-slate-300 rounded-xl p-2.5 outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                {/* PANNELLO VALUTAZIONE AUTOMATICA (AI / PAROLE CHIAVE) */}
                <div className="pt-3 border-t border-slate-100">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <div className="flex items-center gap-2">
                      <Bot className="w-4 h-4 text-indigo-600" />
                      <span className="text-xs font-bold uppercase tracking-wider text-indigo-900">
                        Valutazione Automatica
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setShowAiSuggestions((v) => !v)}
                        className={`text-[11px] font-semibold px-2.5 py-1 rounded-lg border transition ${
                          showAiSuggestions
                            ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                            : 'bg-slate-100 text-slate-500 border-slate-200'
                        }`}
                      >
                        {showAiSuggestions ? 'Nascondi suggerimenti AI' : 'Mostra suggerimenti AI'}
                      </button>
                      <button
                        type="button"
                        disabled={aiLoadingStudyId === currentStudy.id}
                        onClick={() => handleEvaluateStudy(currentStudy)}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-3 py-1.5 rounded-lg transition shadow-sm"
                      >
                        {aiLoadingStudyId === currentStudy.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5" />
                        )}
                        {autoEvaluations[currentStudy.id] ? 'Rivaluta con AI' : 'Valuta con AI'}
                      </button>
                    </div>
                  </div>

                  {showAiSuggestions && autoEvaluations[currentStudy.id] && (() => {
                    const ai = autoEvaluations[currentStudy.id];
                    const badgeCls =
                      ai.decisione === 'includi'
                        ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                        : ai.decisione === 'escludi'
                        ? 'bg-rose-100 text-rose-800 border-rose-300'
                        : 'bg-amber-100 text-amber-800 border-amber-300';
                    const labelText =
                      ai.decisione === 'includi'
                        ? 'Includi'
                        : ai.decisione === 'escludi'
                        ? 'Escludi'
                        : 'Da verificare';
                    return (
                      <div className="bg-indigo-50/50 border border-indigo-200/80 rounded-xl p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className={`text-xs font-bold px-2.5 py-1 rounded-full border ${badgeCls}`}>
                              {labelText} • {ai.confidenza}% confidenza
                            </span>
                            <span className="text-[11px] font-medium bg-white border border-slate-200 text-slate-600 px-2 py-0.5 rounded-full">
                              {ai.method}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleApplyAiSuggestion(ai)}
                            className="inline-flex items-center gap-1.5 text-xs font-semibold bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-300 px-3 py-1.5 rounded-lg transition"
                          >
                            <Zap className="w-3.5 h-3.5" />
                            Applica suggerimento
                          </button>
                        </div>
                        <p className="text-xs text-slate-700 leading-relaxed">{ai.motivazione}</p>
                        {ai.checklist?.length > 0 && (
                          <div>
                            <button
                              type="button"
                              onClick={() => setAiChecklistExpanded((v) => !v)}
                              className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 hover:underline"
                            >
                              {aiChecklistExpanded ? (
                                <ChevronUp className="w-3.5 h-3.5" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5" />
                              )}
                              {aiChecklistExpanded
                                ? 'Nascondi checklist criteri'
                                : `Mostra checklist criteri (${ai.checklist.length})`}
                            </button>
                            {aiChecklistExpanded && (
                              <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                                {ai.checklist.map((item, idx) => (
                                  <div
                                    key={idx}
                                    className="bg-white border border-slate-200 rounded-lg p-2 text-[11px]"
                                  >
                                    <div className="flex items-center justify-between gap-1 mb-0.5">
                                      <span className="font-bold text-slate-800">{item.code}</span>
                                      <span
                                        className={`px-1.5 py-0.5 rounded font-semibold ${
                                          item.status === 'soddisfatto'
                                            ? 'bg-emerald-100 text-emerald-800'
                                            : item.status === 'non_soddisfatto'
                                            ? 'bg-rose-100 text-rose-800'
                                            : 'bg-amber-100 text-amber-800'
                                        }`}
                                      >
                                        {item.status.replace('_', ' ')}
                                      </span>
                                    </div>
                                    <p className="text-slate-600 line-clamp-2">{item.note}</p>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ================= VISTA: INCOLLA ABSTRACT ================= */}
        {activeTab === 'paste' && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
                  <ClipboardPaste className="w-6 h-6 text-indigo-600" />
                  Incolla Abstract
                </h2>
                <p className="text-sm text-slate-500">
                  Inserisci uno studio singolo con evidenziazione in tempo reale oppure incolla più
                  abstract in blocco.
                </p>
              </div>
              <div className="inline-flex bg-slate-200/70 p-1 rounded-xl">
                <button
                  type="button"
                  onClick={() => setPasteMode('single')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                    pasteMode === 'single'
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Studio Singolo
                </button>
                <button
                  type="button"
                  onClick={() => setPasteMode('batch')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                    pasteMode === 'batch'
                      ? 'bg-white text-indigo-700 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Incolla Multiplo (Batch)
                </button>
              </div>
            </div>

            {pasteMode === 'single' ? (
              <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="md:col-span-2">
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Titolo dello studio
                    </label>
                    <input
                      type="text"
                      value={pasteSingle.title}
                      onChange={(e) => setPasteSingle({ ...pasteSingle, title: e.target.value })}
                      placeholder="Es. Nurse-led self-care support training in older adults..."
                      className="w-full text-sm border border-slate-300 rounded-xl px-3 py-2 outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Autori
                    </label>
                    <input
                      type="text"
                      value={pasteSingle.authors}
                      onChange={(e) => setPasteSingle({ ...pasteSingle, authors: e.target.value })}
                      placeholder="Es. Rossi M., Bianchi L."
                      className="w-full text-sm border border-slate-300 rounded-xl px-3 py-2 outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Anno
                      </label>
                      <input
                        type="text"
                        value={pasteSingle.year}
                        onChange={(e) => setPasteSingle({ ...pasteSingle, year: e.target.value })}
                        placeholder="2025"
                        className="w-full text-sm border border-slate-300 rounded-xl px-3 py-2 outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Rivista
                      </label>
                      <input
                        type="text"
                        value={pasteSingle.journal}
                        onChange={(e) =>
                          setPasteSingle({ ...pasteSingle, journal: e.target.value })
                        }
                        placeholder="Journal..."
                        className="w-full text-sm border border-slate-300 rounded-xl px-3 py-2 outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Testo dell’Abstract *
                  </label>
                  <textarea
                    rows={7}
                    value={pasteSingle.abstract}
                    onChange={(e) => setPasteSingle({ ...pasteSingle, abstract: e.target.value })}
                    placeholder="Incolla qui il testo completo dell'abstract..."
                    className="w-full text-sm border border-slate-300 rounded-xl p-3 outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                {pasteSingle.abstract.trim() && (
                  <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        Anteprima parole chiave evidenziate
                      </span>
                      <div className="flex items-center gap-3 text-[11px] text-slate-500">
                        <span className="flex items-center gap-1">
                          <span className="w-2.5 h-2.5 rounded bg-emerald-200 border border-emerald-400"></span>
                          Inclusione
                        </span>
                        <span className="flex items-center gap-1">
                          <span className="w-2.5 h-2.5 rounded bg-rose-200 border border-rose-400"></span>
                          Esclusione
                        </span>
                      </div>
                    </div>
                    <HighlightedAbstract text={pasteSingle.abstract} criteria={criteria} />
                  </div>
                )}

                {/* Risultato Analisi AI preventiva */}
                {pasteSingleAiResult && (
                  <div className="bg-indigo-50/70 border border-indigo-200 rounded-xl p-4 space-y-2">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-indigo-900 flex items-center gap-1.5">
                        <Bot className="w-4 h-4 text-indigo-600" />
                        Valutazione Automatica ({pasteSingleAiResult.method})
                      </span>
                      <span
                        className={`text-xs font-bold px-2.5 py-0.5 rounded-full border ${
                          pasteSingleAiResult.decisione === 'includi'
                            ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                            : pasteSingleAiResult.decisione === 'escludi'
                            ? 'bg-rose-100 text-rose-800 border-rose-300'
                            : 'bg-amber-100 text-amber-800 border-amber-300'
                        }`}
                      >
                        {pasteSingleAiResult.decisione.toUpperCase()} • {pasteSingleAiResult.confidenza}%
                      </span>
                    </div>
                    <p className="text-xs text-slate-700 leading-relaxed">
                      {pasteSingleAiResult.motivazione}
                    </p>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={pasteSingleAiLoading}
                    onClick={handleAnalyzeSinglePaste}
                    className="inline-flex items-center gap-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 px-4 py-2.5 rounded-xl text-sm font-semibold disabled:opacity-60"
                  >
                    {pasteSingleAiLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Bot className="w-4 h-4" />
                    )}
                    Analizza Abstract (AI)
                  </button>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleSavePastedSingle(false)}
                      className="inline-flex items-center gap-2 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 px-4 py-2.5 rounded-xl text-sm font-semibold"
                    >
                      <Save className="w-4 h-4" />
                      Salva e aggiungi allo screening
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSavePastedSingle(true)}
                      className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white px-5 py-2.5 rounded-xl text-sm font-semibold shadow-sm"
                    >
                      <FileSearch className="w-4 h-4" />
                      Salva e vai subito allo screening
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
                <div className="text-xs text-slate-600 bg-indigo-50/70 border border-indigo-100 rounded-xl p-3">
                  Incolla più abstract separati da <code className="font-bold">---</code> oppure da
                  una riga vuota doppia. Il sistema riconosce automaticamente eventuali righe
                  iniziali come titolo, l’anno (es. 2025) e i prefissi semplificati{' '}
                  <code className="font-semibold">TI -</code> /{' '}
                  <code className="font-semibold">AB -</code>.
                </div>

                <textarea
                  rows={10}
                  value={pasteBatchRaw}
                  onChange={(e) => setPasteBatchRaw(e.target.value)}
                  placeholder={`Titolo primo studio (2025)\nTesto dell'abstract del primo studio...\n\n---\n\nTitolo secondo studio (2026)\nTesto dell'abstract del secondo studio...`}
                  className="w-full text-sm border border-slate-300 rounded-xl p-3 outline-none focus:ring-2 focus:ring-indigo-500 font-mono"
                />

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs text-slate-700">
                    <span className="font-semibold">Valutazione automatica al salvataggio:</span>
                    <select
                      value={pasteBatchAutoEval}
                      onChange={(e) => setPasteBatchAutoEval(e.target.value)}
                      className="border border-slate-300 rounded-lg px-2.5 py-1.5 bg-white text-xs font-medium"
                    >
                      <option value="none">Nessuna</option>
                      <option value="heuristic">Euristica parole chiave (immediata)</option>
                      <option value="ai">AI Gemini (con fallback locale)</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={handleAnalyzeBatch}
                    className="inline-flex items-center gap-2 bg-slate-800 hover:bg-slate-900 text-white px-4 py-2 rounded-xl text-sm font-semibold"
                  >
                    <Sparkles className="w-4 h-4" />
                    Analizza e genera anteprima
                  </button>
                  {pasteBatchPreview.length > 0 && (
                    <button
                      type="button"
                      onClick={handleSavePastedBatch}
                      className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2 rounded-xl text-sm font-semibold shadow-sm"
                    >
                      <Save className="w-4 h-4" />
                      Conferma e importa {pasteBatchPreview.length} studi
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ================= VISTA NUOVA: VALUTAZIONE AUTOMATICA BATCH ================= */}
        {activeTab === 'autoEval' && (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
                  <Bot className="w-6 h-6 text-indigo-600" />
                  Valutazione Automatica Batch
                </h2>
                <p className="text-sm text-slate-500">
                  Avvia la pre-valutazione con AI Gemini (con fallback trasparente su parole chiave)
                  e confronta i verdetti automatici con il consenso umano.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={batchEvaluating}
                  onClick={() => handleBatchEvaluateAll('heuristic')}
                  className="inline-flex items-center gap-2 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-60 text-slate-700 px-3.5 py-2 rounded-xl text-sm font-semibold shadow-sm"
                >
                  <Zap className="w-4 h-4 text-amber-500" />
                  Euristica rapida
                </button>
                <button
                  type="button"
                  disabled={batchEvaluating}
                  onClick={() => handleBatchEvaluateAll('ai')}
                  className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-4 py-2 rounded-xl text-sm font-semibold shadow-sm"
                >
                  {batchEvaluating ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  Valuta tutti gli studi non valutati
                </button>
              </div>
            </div>

            {batchEvaluating && (
              <div className="bg-indigo-50 border border-indigo-200 rounded-2xl p-4 space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-indigo-900">
                  <span>Valutazione automatica in corso...</span>
                  <span>
                    {batchProgress.done} / {batchProgress.total}
                  </span>
                </div>
                <div className="w-full h-2.5 bg-indigo-100 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-indigo-600 transition-all duration-300"
                    style={{
                      width: `${
                        batchProgress.total
                          ? Math.round((batchProgress.done / batchProgress.total) * 100)
                          : 0
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="p-4">Studio</th>
                    <th className="p-4 whitespace-nowrap">Verdetto Automatico</th>
                    <th className="p-4 whitespace-nowrap">Confidenza</th>
                    <th className="p-4 whitespace-nowrap">Metodo</th>
                    <th className="p-4 whitespace-nowrap">Consenso Umano</th>
                    <th className="p-4 whitespace-nowrap">Concordanza</th>
                    <th className="p-4 whitespace-nowrap text-right">Azione</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {studies.map((s, idx) => {
                    const ai = autoEvaluations[s.id];
                    const human = computeStudyStatus(
                      s.id,
                      decisionsByStudy[s.id],
                      finalDecisions[s.id]
                    );
                    const humanMapped =
                      human.status === 'include'
                        ? 'includi'
                        : human.status === 'exclude'
                        ? 'escludi'
                        : human.status === 'maybe'
                        ? 'forse'
                        : null;
                    const concordanza =
                      ai && humanMapped
                        ? ai.decisione === humanMapped
                          ? 'Accordo'
                          : 'Disaccordo'
                        : '-';
                    return (
                      <tr key={s.id} className="hover:bg-slate-50/70 transition">
                        <td className="p-4">
                          <button
                            type="button"
                            onClick={() => {
                              setCurrentStudyIndex(idx);
                              const existing = decisionsByStudy[s.id]?.[currentReviewerId];
                              setDraftNotes(existing?.notes || '');
                              setActiveTab('screening');
                            }}
                            className="text-left font-semibold text-slate-900 hover:text-indigo-600 hover:underline line-clamp-1 transition"
                          >
                            {s.title}
                          </button>
                          {ai?.motivazione && (
                            <p className="text-xs text-slate-500 line-clamp-1 mt-0.5">
                              {ai.motivazione}
                            </p>
                          )}
                        </td>
                        <td className="p-4 whitespace-nowrap">
                          {ai ? (
                            <span
                              className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                                ai.decisione === 'includi'
                                  ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                  : ai.decisione === 'escludi'
                                  ? 'bg-rose-50 text-rose-700 border-rose-200'
                                  : 'bg-amber-50 text-amber-700 border-amber-200'
                              }`}
                            >
                              {ai.decisione === 'includi'
                                ? 'Includi'
                                : ai.decisione === 'escludi'
                                ? 'Escludi'
                                : 'Da verificare'}
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400 italic">Non valutato</span>
                          )}
                        </td>
                        <td className="p-4 whitespace-nowrap text-xs font-semibold text-slate-700">
                          {ai ? `${ai.confidenza}%` : '-'}
                        </td>
                        <td className="p-4 whitespace-nowrap text-xs text-slate-500">
                          {ai ? ai.method : '-'}
                        </td>
                        <td className="p-4 whitespace-nowrap">
                          <StatusBadge status={human.status} label={human.label} />
                        </td>
                        <td className="p-4 whitespace-nowrap text-xs font-semibold">
                          {concordanza === 'Accordo' ? (
                            <span className="text-emerald-700">✓ Accordo</span>
                          ) : concordanza === 'Disaccordo' ? (
                            <span className="text-rose-700">≠ Disaccordo</span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>
                        <td className="p-4 whitespace-nowrap text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setCurrentStudyIndex(idx);
                                const existing = decisionsByStudy[s.id]?.[currentReviewerId];
                                setDraftNotes(existing?.notes || '');
                                setActiveTab('screening');
                              }}
                              className="text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 px-2.5 py-1 rounded-lg transition"
                            >
                              Apri e valuta
                            </button>
                            <button
                              disabled={aiLoadingStudyId === s.id}
                              onClick={() => handleEvaluateStudy(s)}
                              className="text-xs font-semibold text-indigo-600 hover:underline disabled:opacity-50"
                            >
                              {aiLoadingStudyId === s.id ? 'Analisi...' : ai ? 'Rivaluta AI' : 'Valuta AI'}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ================= VISTA 3: GESTIONE STUDI ================= */}
      </main>
    </div>
  );
}