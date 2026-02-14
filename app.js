
/* Soil Trial Economics Tool - single file app.js (no external libraries) */
(() => {
  'use strict';

  const TOOL_VERSION = '1.0.2';
  const REQUIRED_CANON = ['treatment_name','is_control','yield_t_ha','total_cost_per_ha'];

  // Common aliases / near matches (deterministic mapping)
  const ALIASES = {
    treatment_name: ['treatment','treatment name','amendment_name','amendment name','practice','practice_change_label'],
    is_control: ['control','is control','control_flag','controlflag','reference','iscontrol'],
    yield_t_ha: ['yield','yield t ha','yield_t/ha','yield (t/ha)','yield_t_ha_raw'],
    total_cost_per_ha: ['total_cost','total cost per ha','total cost ($/ha)','total_cost_per_ha_raw','cost_total_per_ha','total cost']
  };

  const state = {
    fileName: 'example_data.tsv',
    rawText: '',
    rawRows: [],
    headers: [],
    mapping: {},
    cleanedRows: [],
    issues: [],
    settings: { pricePerT: 500, years: 10, discountPct: 5 },
    referenceControlName: null,
    analysis: null,
    audit: { uploadedAt: null, rowCount: 0, treatmentCount: 0, controlCount: 0 }
  };

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);

  function showToast(message, type='success'){
    const t = $('toast');
    if(!t) return;
    t.className = `toast ${type}`;
    t.textContent = message;
    t.hidden = false;
    window.clearTimeout(showToast._timer);
    showToast._timer = window.setTimeout(() => { t.hidden = true; }, 4200);
  }

  function setStatus(line){
    $('statusLine').textContent = line;
  }

  function setReadiness(level){
    const el = $('readiness');
    el.classList.remove('readiness-green','readiness-amber','readiness-red');
    if(level === 'green'){ el.classList.add('readiness-green'); el.textContent = 'Green'; }
    else if(level === 'red'){ el.classList.add('readiness-red'); el.textContent = 'Red'; }
    else { el.classList.add('readiness-amber'); el.textContent = 'Amber'; }
  }

  function fmtMoney(x){
    if(x === null || x === undefined || Number.isNaN(x)) return '-';
    const v = Number(x);
    return v.toLocaleString(undefined,{minimumFractionDigits:0, maximumFractionDigits:0});
  }

  function fmtMoney2(x){
    if(x === null || x === undefined || Number.isNaN(x)) return '-';
    const v = Number(x);
    return v.toLocaleString(undefined,{minimumFractionDigits:2, maximumFractionDigits:2});
  }

  function fmtNum(x, dp=2){
    if(x === null || x === undefined || Number.isNaN(x)) return '-';
    return Number(x).toLocaleString(undefined,{minimumFractionDigits:dp, maximumFractionDigits:dp});
  }

  function updateMeta(){
    $('metaFile').textContent = state.fileName || '-';
    $('metaRows').textContent = String(state.audit.rowCount || 0);
    $('metaTreatments').textContent = String(state.audit.treatmentCount || 0);
    $('metaControls').textContent = String(state.audit.controlCount || 0);
    $('toolVersion').textContent = TOOL_VERSION;
  }

  // ---------- Tabs ----------
  function initTabs(){
    const tabs = Array.from(document.querySelectorAll('.tab'));
    const panels = {
      home: $('tab-home'),
      data: $('tab-data'),
      results: $('tab-results'),      export: $('tab-export')
      ,sensitivity: $('tab-sensitivity')
    };

    function activate(tabName){
      tabs.forEach(btn => {
        const active = btn.dataset.tab === tabName;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      Object.entries(panels).forEach(([name, panel]) => {
        if(!panel) return;
        const active = name === tabName;
        panel.hidden = !active;
        panel.classList.toggle('is-active', active);
      });
    }

    tabs.forEach(btn => btn.addEventListener('click', () => activate(btn.dataset.tab)));
    document.querySelectorAll('[data-goto]').forEach(b => b.addEventListener('click', () => activate(b.dataset.goto)));
  }

  // ---------- Tooltip (keyboard accessible) ----------
  function initTooltips(){
    const tip = $('tooltip');
    if(!tip) return;

    function show(el){
      const txt = el.getAttribute('data-tip');
      if(!txt) return;
      tip.textContent = txt;
      tip.hidden = false;
      const r = el.getBoundingClientRect();
      const pad = 10;
      const top = Math.max(12, r.bottom + pad);
      const left = Math.min(window.innerWidth - 20 - 320, Math.max(12, r.left));
      tip.style.top = `${top}px`;
      tip.style.left = `${left}px`;
    }
    function hide(){ tip.hidden = true; }

    document.querySelectorAll('[data-tip]').forEach(el => {
      el.addEventListener('mouseenter', () => show(el));
      el.addEventListener('mouseleave', hide);
      el.addEventListener('focus', () => show(el));
      el.addEventListener('blur', hide);
    });
    window.addEventListener('scroll', hide, {passive:true});
  }

  // ---------- Parsing ----------
  function detectDelimiter(text){
    const firstLine = (text.split(/\r?\n/).find(l => l.trim().length>0) || '');
    const tabs = (firstLine.match(/\t/g) || []).length;
    const commas = (firstLine.match(/,/g) || []).length;
    return tabs >= commas ? '\t' : ',';
  }

  function parseDelimited(text){
    const delim = detectDelimiter(text);
    const lines = text.split(/\r?\n/).filter(l => l.trim().length>0);
    if(lines.length === 0) return { headers: [], rows: [] };
    const headers = splitLine(lines[0], delim).map(h => h.trim());
    const rows = [];
    for(let i=1;i<lines.length;i++){
      const parts = splitLine(lines[i], delim);
      const row = {};
      for(let c=0;c<headers.length;c++){
        row[headers[c]] = (parts[c] ?? '').trim();
      }
      rows.push(row);
    }
    return { headers, rows };
  }

  function splitLine(line, delim){
    // minimal CSV support for commas, handles quoted values. TSV assumed unquoted.
    if(delim === '\t') return line.split('\t');
    const out = [];
    let cur = '';
    let inQ = false;
    for(let i=0;i<line.length;i++){
      const ch = line[i];
      if(ch === '"' ){ inQ = !inQ; continue; }
      if(ch === ',' && !inQ){ out.push(cur); cur=''; continue; }
      cur += ch;
    }
    out.push(cur);
    return out;
  }

  function normalizeHeader(h){
    return (h||'')
      .toString()
      .trim()
      .toLowerCase()
      .replace(/[\s\-_]+/g,' ')
      .replace(/[^\w\s]/g,'')
      .trim();
  }

  function proposeMapping(headers){
    const norm = headers.map(h => ({raw:h, norm:normalizeHeader(h)}));
    const mapping = {};
    const used = new Set();

    function bestMatch(target){
      const candidates = [target, ...(ALIASES[target] || [])].map(normalizeHeader);
      let best = null, bestScore = -1;
      for(const h of norm){
        if(used.has(h.raw)) continue;
        let score = 0;
        for(const c of candidates){
          if(h.norm === c) score = Math.max(score, 100);
          else if(h.norm.includes(c) || c.includes(h.norm)) score = Math.max(score, 80);
          else score = Math.max(score, similarity(h.norm, c));
        }
        if(score > bestScore){ bestScore = score; best = h.raw; }
      }
      return bestScore >= 65 ? {col:best, score:bestScore} : null;
    }

    for(const canon of REQUIRED_CANON){
      const m = bestMatch(canon);
      if(m){ mapping[canon] = m.col; used.add(m.col); }
      else mapping[canon] = null;
    }
    return mapping;
  }

  function similarity(a,b){
    // simple Dice coefficient on bigrams
    if(!a || !b) return 0;
    const bigrams = (s) => {
      const out = [];
      const t = ` ${s} `;
      for(let i=0;i<t.length-1;i++) out.push(t.slice(i,i+2));
      return out;
    };
    const A = bigrams(a), B = bigrams(b);
    const m = new Map();
    A.forEach(x => m.set(x, (m.get(x)||0)+1));
    let inter = 0;
    B.forEach(x => { const v = m.get(x)||0; if(v>0){ inter++; m.set(x, v-1); }});
    return Math.round(200 * inter / (A.length + B.length)); // scale to 0-100-ish
  }

  function coerceNumber(v){
    if(v === null || v === undefined) return null;
    const s = String(v).trim();
    if(s === '') return null;
    const cleaned = s.replace(/\$/g,'').replace(/,/g,'').replace(/\s+/g,'');
    const num = Number(cleaned);
    if(Number.isNaN(num)) return null;
    return num;
  }

  function coerceBool(v){
    const s = String(v ?? '').trim().toLowerCase();
    if(['true','t','1','yes','y'].includes(s)) return true;
    if(['false','f','0','no','n',''].includes(s)) return false;
    return false;
  }

  function cleanRows(rawRows, mapping){
    const cleaned = [];
    const issues = [];
    for(const r of rawRows){
      const row = {...r};
      // Create canonical fields
      row.treatment_name = (mapping.treatment_name ? r[mapping.treatment_name] : r['treatment_name']) ?? '';
      row.is_control = (mapping.is_control ? r[mapping.is_control] : r['is_control']) ?? '';
      row.yield_t_ha = (mapping.yield_t_ha ? r[mapping.yield_t_ha] : r['yield_t_ha']) ?? '';
      row.total_cost_per_ha = (mapping.total_cost_per_ha ? r[mapping.total_cost_per_ha] : r['total_cost_per_ha']) ?? '';

      // Coerce
      const tname = String(row.treatment_name||'').trim();
      const isControl = coerceBool(row.is_control);
      const y = coerceNumber(row.yield_t_ha);
      const c = coerceNumber(row.total_cost_per_ha);

      row.__canon = { treatment_name: tname, is_control: isControl, yield_t_ha: y, total_cost_per_ha: c };
      cleaned.push(row);
    }

    // Unit and format warnings (non blocking)
    const ys = cleaned.map(r => r.__canon.yield_t_ha).filter(v => v !== null);
    if(ys.length){
      const p50 = percentile(ys, 0.5);
      if(p50 > 50){
        issues.push({level:'warn', text:'Yield values look very large. If your yield is in kilograms per hectare, convert to tonnes per hectare (divide by 1000).'});
      }
      if(Math.min(...ys) < 0){
        issues.push({level:'warn', text:'Some yield values are negative. Check for data entry errors.'});
      }
    }
    const cs = cleaned.map(r => r.__canon.total_cost_per_ha).filter(v => v !== null);
    if(cs.length){
      const p50 = percentile(cs, 0.5);
      if(p50 > 20000){
        issues.push({level:'warn', text:'Cost values look very large. Check whether costs were entered in cents or for a whole farm rather than per hectare.'});
      }
      if(Math.min(...cs) < 0){
        issues.push({level:'warn', text:'Some cost values are negative. Check for data entry errors.'});
      }
    }

    return { cleaned, issues };
  }

  function percentile(arr, p){
    const a = [...arr].sort((x,y)=>x-y);
    const idx = (a.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if(lo === hi) return a[lo];
    return a[lo] + (a[hi]-a[lo])*(idx-lo);
  }

  function validateMinimum(cleaned){
    const controls = cleaned.filter(r => r.__canon.is_control);
    const treatments = cleaned.filter(r => !r.__canon.is_control);
    const miss = [];
    if(!controls.length) miss.push('No control identified. Mark at least one row as control in the is_control column. Example: TRUE.');
    if(!treatments.length) miss.push('No treatment rows found. Include at least one row where is_control is FALSE.');
    const missingYield = cleaned.some(r => r.__canon.yield_t_ha === null);
    const missingCost = cleaned.some(r => r.__canon.total_cost_per_ha === null);
    if(missingYield) miss.push('Some yield_t_ha values are missing or not numeric. Example fix: enter 6.2 (no units).');
    if(missingCost) miss.push('Some total_cost_per_ha values are missing or not numeric. Example fix: enter 850 (no dollar sign).');
    return miss;
  }

  function computeCounts(cleaned){
    const rows = cleaned.length;
    const treatments = new Set(cleaned.map(r => r.__canon.treatment_name).filter(Boolean));
    const controls = cleaned.filter(r => r.__canon.is_control);
    const controlNames = new Set(controls.map(r => r.__canon.treatment_name).filter(Boolean));
    return { rows, treatments: treatments.size, controls: controlNames.size, controlNames: [...controlNames] };
  }

  function populateControlSelect(controlNames){
    const sel = $('controlSelect');
    sel.innerHTML = '';
    if(!controlNames.length){
      const o = document.createElement('option');
      o.value = '';
      o.textContent = 'No control detected';
      sel.appendChild(o);
      sel.disabled = true;
      return;
    }
    sel.disabled = false;
    controlNames.forEach(name => {
      const o = document.createElement('option');
      o.value = name;
      o.textContent = name;
      sel.appendChild(o);
    });
  }

  // ---------- Analysis ----------
  function discountFactor(r, years){
    let s = 0;
    for(let t=1;t<=years;t++){
      s += 1 / Math.pow(1+r, t);
    }
    return s;
  }

  function aggregateByTreatment(cleaned){
    const groups = new Map();
    for(const row of cleaned){
      const t = row.__canon.treatment_name || '(blank)';
      if(!groups.has(t)) groups.set(t, { name:t, isControl:false, yields:[], costs:[], rows:[] });
      const g = groups.get(t);
      g.isControl = g.isControl || !!row.__canon.is_control;
      if(row.__canon.yield_t_ha !== null) g.yields.push(row.__canon.yield_t_ha);
      if(row.__canon.total_cost_per_ha !== null) g.costs.push(row.__canon.total_cost_per_ha);
      g.rows.push(row);
    }
    const out = [];
    for(const g of groups.values()){
      out.push({
        name: g.name,
        isControl: g.isControl,
        n: g.rows.length,
        meanYield: mean(g.yields),
        meanCost: mean(g.costs),
        yields: g.yields,
        costs: g.costs
      });
    }
    return out;
  }

  function mean(arr){
    if(!arr || !arr.length) return null;
    return arr.reduce((a,b)=>a+b,0) / arr.length;
  }

  function runAnalysis(){
    if(!state.cleanedRows.length){
      showToast('No data loaded. Upload a file first.', 'warn');
      return;
    }

    // Determine readiness and indicative mode
    const mappingOk = REQUIRED_CANON.every(k => !!state.mapping[k]);
    const minIssues = validateMinimum(state.cleanedRows);
    const counts = computeCounts(state.cleanedRows);
    const readiness = minIssues.length ? 'red' : (mappingOk ? 'green' : 'amber');
    setReadiness(readiness);

    if(minIssues.length){
      showToast('Cannot run analysis. Fix the data issues in the Data tab.', 'error');
      renderIssues(minIssues, true);
      return;
    }

    // Choose reference control name
    if(!state.referenceControlName){
      state.referenceControlName = counts.controlNames[0] || null;
    }
    $('currentControl').textContent = state.referenceControlName || '-';
    $('controlNameResult').textContent = state.referenceControlName || '-';

    const aggs = aggregateByTreatment(state.cleanedRows);
    const controlAgg = aggs.find(a => a.name === state.referenceControlName && a.isControl) || aggs.find(a => a.isControl);
    const treatedAggs = aggs.filter(a => !a.isControl);

    const r = Math.max(0, Number(state.settings.discountPct)/100);
    const years = Math.max(1, Math.round(Number(state.settings.years)));
    const price = Math.max(0, Number(state.settings.pricePerT));

    const DF = discountFactor(r, years);

    // Build results per treatment
    const rows = [];
    for(const a of aggs){
      const y = a.meanYield;
      const c = a.meanCost;
      const pvB = (y === null) ? null : y * price * DF;
      const pvC = (c === null) ? null : c * DF;
      const npv = (pvB === null || pvC === null) ? null : (pvB - pvC);
      const bcr = (pvB === null || pvC === null || pvC === 0) ? null : (pvB / pvC);
      const roi = (npv === null || pvC === null || pvC === 0) ? null : (npv / pvC * 100);
      rows.push({
        treatment: a.name,
        isControl: a.isControl,
        n: a.n,
        meanYield: y,
        meanCost: c,
        pvBenefit: pvB,
        pvCost: pvC,
        npv,
        bcr,
        roi
      });
    }

    const controlRow = rows.find(x => x.treatment === controlAgg.name);
    for(const row of rows){
      if(!controlRow || row.npv === null || controlRow.npv === null){
        row.deltaNpv = null;
      } else {
        row.deltaNpv = row.npv - controlRow.npv;
      }
    }

    const fullCapable = rows.every(rw => rw.meanYield !== null && rw.meanCost !== null);
    $('badgeIndicative').classList.toggle('badge-hidden', fullCapable);

    // Leaderboard: treatments excluding control, sort by NPV
    const leaderboard = rows
      .filter(rw => !rw.isControl)
      .slice()
      .sort((a,b) => (b.npv ?? -Infinity) - (a.npv ?? -Infinity));

    state.analysis = {
      DF, r, years, price,
      controlName: controlAgg.name,
      control: controlRow,
      all: rows,
      leaderboard,
      replicate: buildReplicateView(state.cleanedRows)
    };

    renderResults();
    buildBriefPrompt();
    renderAuditTrail();
    showToast('Analysis updated. Review results.', 'success');
  }

  function runSensitivity(){
    if(!state.analysis){
      showToast('Run the analysis first.', 'warn');
      return;
    }

    const base = {
      price: state.analysis.price,
      years: state.analysis.years,
      discountPct: state.analysis.r * 100
    };

    const scenarios = [
      { name: 'Base', ...base },
      { name: 'Price -20%', price: base.price * 0.8, years: base.years, discountPct: base.discountPct },
      { name: 'Price +20%', price: base.price * 1.2, years: base.years, discountPct: base.discountPct },
      { name: 'Discount 0%', price: base.price, years: base.years, discountPct: 0 },
      { name: 'Discount 10%', price: base.price, years: base.years, discountPct: 10 },
      { name: 'Years 5', price: base.price, years: 5, discountPct: base.discountPct },
      { name: 'Years 15', price: base.price, years: 15, discountPct: base.discountPct }
    ];

    const tableRows = scenarios.map(s => computeScenarioRanking(s));
    renderSensitivity(tableRows);

    const baseTop = tableRows.find(r => r.scenario === 'Base');
    const stableCount = tableRows.filter(r => r.topTreatment === baseTop.topTreatment).length;
    const msg = stableCount === tableRows.length
      ? `The top treatment stays the same (${baseTop.topTreatment}) across all sensitivity checks.`
      : `The top treatment changes in ${tableRows.length - stableCount} of ${tableRows.length} checks. Base case top treatment is ${baseTop.topTreatment}.`;
    $('sensitivitySummaryText').textContent = msg;
    showToast('Sensitivity updated.', 'success');
  }

  function computeScenarioRanking(s){
    const price = Math.max(0, Number(s.price));
    const years = Math.max(1, Math.round(Number(s.years)));
    const r = Math.max(0, Number(s.discountPct)/100);
    const DF = discountFactor(r, years);

    // Recompute NPV for each treatment using mean yield and mean cost
    const rows = state.analysis.all.map(a => {
      const pvB = (a.meanYield === null) ? null : a.meanYield * price * DF;
      const pvC = (a.meanCost === null) ? null : a.meanCost * DF;
      const npv = (pvB === null || pvC === null) ? null : pvB - pvC;
      return { treatment: a.treatment, isControl: a.isControl, npv };
    });

    const control = rows.find(rw => rw.treatment === state.analysis.controlName) || rows.find(rw => rw.isControl);
    const treated = rows.filter(rw => !rw.isControl).slice().sort((a,b) => (b.npv ?? -Infinity) - (a.npv ?? -Infinity));
    const top = treated[0] || null;
    const topDelta = (!top || !control || top.npv === null || control.npv === null) ? null : (top.npv - control.npv);

    return {
      scenario: s.name,
      price,
      years,
      discountPct: r * 100,
      topTreatment: top ? top.treatment : '-',
      topNpv: top ? top.npv : null,
      topDeltaNpv: topDelta
    };
  }

  function buildReplicateView(cleaned){
    // Keep it simple: replicate table with treatment, is_control, yield, cost
    return cleaned.map(r => ({
      treatment: r.__canon.treatment_name,
      is_control: r.__canon.is_control ? 'TRUE' : 'FALSE',
      yield_t_ha: r.__canon.yield_t_ha,
      total_cost_per_ha: r.__canon.total_cost_per_ha
    }));
  }

  // ---------- Rendering ----------
  function renderIssues(messages, overwrite=false){
    const panel = $('validatePanel');
    const list = $('previewIssues');
    if(overwrite) list.innerHTML = '';
    messages.forEach(m => {
      const div = document.createElement('div');
      div.className = 'issue bad';
      div.textContent = m;
      list.appendChild(div);
    });
    panel.hidden = false;
  }

  function renderPreview(){
    const panel = $('validatePanel');
    const summary = $('previewSummary');
    const issuesEl = $('previewIssues');
    const mapEl = $('mappingDetails');

    panel.hidden = false;
    issuesEl.innerHTML = '';
    summary.innerHTML = '';
    mapEl.textContent = '';

    const counts = computeCounts(state.cleanedRows);
    const detected = [
      `Detected columns: ${state.headers.length}`,
      `Rows: ${counts.rows}`,
      `Unique treatments: ${counts.treatments}`,
      `Control labels found: ${counts.controls}`
    ];
    detected.forEach(t => {
      const d = document.createElement('div');
      d.textContent = t;
      summary.appendChild(d);
    });

    const mapLines = REQUIRED_CANON.map(k => {
      const v = state.mapping[k];
      return `${k}  <=  ${v ? v : '(not matched)'}`;
    }).join('\n');
    mapEl.textContent = mapLines;

    // issues: mapping + unit warnings + minimum checks
    const mappingMissing = REQUIRED_CANON.filter(k => !state.mapping[k]);
    if(mappingMissing.length){
      addIssue('warn', `Some required fields were not matched automatically: ${mappingMissing.join(', ')}. Use the template, or accept mapping and then check the results.`);
    } else {
      addIssue('good', 'Required fields matched. You can upload and run analysis.');
    }

    state.issues.forEach(it => addIssue(it.level, it.text));

    const mins = validateMinimum(state.cleanedRows);
    mins.forEach(m => addIssue('bad', m));

    function addIssue(level, text){
      const div = document.createElement('div');
      div.className = `issue ${level === 'good' ? 'good' : (level === 'bad' ? 'bad' : 'warn')}`;
      div.textContent = text;
      issuesEl.appendChild(div);
    }
  }

  function renderAssumptions(){
    const box = $('assumptionsBoxHome');
    if(!box) return;
    const s = state.settings;
    box.innerHTML = '';
    box.appendChild(row('Grain price', `$${fmtMoney(s.pricePerT)} per tonne`));
    box.appendChild(row('Years', `${s.years}`));
    box.appendChild(row('Discount rate', `${fmtNum(s.discountPct,1)}%`));
    function row(label, value){
      const div = document.createElement('div');
      div.className = 'row';
      div.innerHTML = `<span>${label}</span><strong>${value}</strong>`;
      return div;
    }
  }

  function renderResults(){
    if(!state.analysis){
      $('leaderboardWrap').innerHTML = '';
      $('detailTableWrap').innerHTML = '';
      $('replicateTableWrap').innerHTML = '';
      return;
    }
    const a = state.analysis;

    // Summary
    const top = a.leaderboard[0];
    $('topTreatment').textContent = top ? top.treatment : '-';
    $('controlNameResult').textContent = a.controlName || '-';

    if(top && a.control){
      const d = top.deltaNpv;
      $('topDeltaNpv').textContent = d === null ? '-' : `$${fmtMoney(d)}`;
      $('topTreatmentWhy').textContent = `Higher net present value than the control over ${a.years} years at ${fmtNum(a.r*100,1)}% discount rate.`;
    } else {
      $('topDeltaNpv').textContent = '-';
      $('topTreatmentWhy').textContent = '-';
    }


    // Farmer friendly interpretation
    const interp = [];
    if(top && a.control){
      const dy = (top.meanYield ?? null) !== null ? (top.meanYield - a.control.meanYield) : null;
      const dc = (top.meanCost ?? null) !== null ? (top.meanCost - a.control.meanCost) : null;
      const dnpv = top.deltaNpv;
      interp.push(`Top option: ${top.treatment}.`);
      if(dy !== null){
        const sign = dy >= 0 ? 'higher' : 'lower';
        interp.push(`Average yield is ${Math.abs(dy).toFixed(2)} t/ha ${sign} than the control.`);
      }
      if(dc !== null){
        const sign = dc >= 0 ? 'higher' : 'lower';
        interp.push(`Average cost is $${Math.abs(dc).toFixed(0)} per hectare ${sign} than the control.`);
      }
      if(dnpv !== null){
        const sign = dnpv >= 0 ? 'better' : 'worse';
        interp.push(`Overall, this is $${fmtMoney(Math.abs(dnpv))} per hectare ${sign} than the control in net present value.`);
      }
      interp.push(`Assumptions used: price $${fmtMoney(a.price)} per tonne, ${a.years} years, discount rate ${(a.r*100).toFixed(1)}%.`);
      if(a.indicative){
        interp.push('These results are indicative because some optional fields are missing. The ranking still compares treatment averages against the control.');
      } else {
        interp.push('Results compare treatment averages against the control and account for the time value of money through discounting.');
      }
    } else {
      interp.push('Upload a file and run analysis to see an interpretation here.');
    }
    const tEl = $('farmerInterpretationText');
    if(tEl) tEl.textContent = interp.join(' ');
    // Leaderboard table
    $('leaderboardWrap').innerHTML = tableHtml(
      ['Rank','Treatment','Replicates','NPV ($/ha)','Difference vs control ($/ha)','BCR'],
      a.leaderboard.map((r, idx) => [
        String(idx+1),
        r.treatment,
        String(r.n),
        numCell(r.npv),
        numCell(r.deltaNpv),
        numCell(r.bcr, 2)
      ])
    );

    // Detail table
    $('detailTableWrap').innerHTML = tableHtml(
      ['Treatment','Control?','Replicates','Mean yield (t/ha)','Mean cost ($/ha)','PV benefits','PV costs','NPV','BCR','ROI (%)','ΔNPV vs control'],
      a.all
        .slice()
        .sort((x,y)=> (y.npv??-Infinity) - (x.npv??-Infinity))
        .map(r => [
          r.treatment,
          r.isControl ? 'Yes' : 'No',
          String(r.n),
          numCell(r.meanYield, 2),
          numCell(r.meanCost, 0),
          numCell(r.pvBenefit, 0),
          numCell(r.pvCost, 0),
          numCell(r.npv, 0),
          numCell(r.bcr, 2),
          numCell(r.roi, 1),
          numCell(r.deltaNpv, 0)
        ])
    );

    // Replicate view
    $('replicateTableWrap').innerHTML = tableHtml(
      ['Treatment','Control?','Yield (t/ha)','Total cost ($/ha)'],
      a.replicate.map(r => [
        r.treatment,
        r.is_control,
        numCell(r.yield_t_ha, 2),
        numCell(r.total_cost_per_ha, 0)
      ]),
      true
    );
  }

  function renderSensitivity(rows){
    const wrap = $('sensitivityTableWrap');
    if(!wrap){
      return;
    }
    if(!rows || !rows.length){
      wrap.innerHTML = '';
      return;
    }
    wrap.innerHTML = tableHtml(
      ['Scenario','Price ($/t)','Years','Discount (%)','Top treatment','Top NPV ($/ha)','Top ΔNPV vs control ($/ha)'],
      rows.map(r => [
        r.scenario,
        numCell(r.price, 0),
        String(r.years),
        numCell(r.discountPct, 1),
        escapeHtml(r.topTreatment),
        numCell(r.topNpv, 0),
        numCell(r.topDeltaNpv, 0)
      ])
    );
  }

  function numCell(v, dp=0){
    if(v === null || v === undefined || Number.isNaN(Number(v))) return '<span class="muted">-</span>';
    const n = Number(v);
    return `<span class="num">${n.toLocaleString(undefined,{minimumFractionDigits:dp, maximumFractionDigits:dp})}</span>`;
  }

  function tableHtml(headers, rows, allowSmall=false){
    const th = headers.map(h => `<th>${escapeHtml(h)}</th>`).join('');
    const tr = rows.map(r => `<tr>${r.map((c,i)=> `<td class="${(String(headers[i]).includes('$')||String(headers[i]).includes('NPV')||String(headers[i]).includes('cost')||String(headers[i]).includes('yield')||String(headers[i]).includes('PV')||String(headers[i]).includes('BCR')||String(headers[i]).includes('ROI')||String(headers[i]).includes('Δ')) ? 'num':''}">${typeof c === 'string' ? c : escapeHtml(String(c))}</td>`).join('')}</tr>`).join('');
    const cls = allowSmall ? '' : '';
    return `<table class="${cls}"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`;
  }

  function escapeHtml(s){
    return String(s).replace(/[&<>"']/g, (m)=>({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[m]));
  }

  // ---------- Plots (Canvas, no libs) ----------
  function renderPlots(){
    if(!state.analysis) return;
    drawNpvBar('plotNpv');
    drawBenefitsCosts('plotBC');
    drawScatter('plotScatter');
    drawSpread('plotSpread');
  }

  function canvasCtx(id, desiredCssHeight=null){
    const c = $(id);
    if(!c) return null;
    if(desiredCssHeight){
      c.style.height = `${desiredCssHeight}px`;
    }
    const ctx = c.getContext('2d');
    const ratio = window.devicePixelRatio || 1;
    const w = c.clientWidth || c.width;
    const h = c.clientHeight || c.height;
    c.width = Math.max(1, Math.round(w * ratio));
    c.height = Math.max(1, Math.round(h * ratio));
    ctx.setTransform(ratio,0,0,ratio,0,0);
    ctx.clearRect(0,0,w,h);
    ctx.font = '12px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    ctx.fillStyle = '#111827';
    ctx.textBaseline = 'alphabetic';
    return {ctx, w, h};
  }

  function niceTicks(min, max, target=5){
    if(!isFinite(min) || !isFinite(max)) return {min:0,max:1,ticks:[0,1]};
    if(min === max){
      const bump = (Math.abs(min) || 1) * 0.1;
      min -= bump; max += bump;
    }
    const span = max - min;
    const step0 = span / Math.max(1, target);
    const pow10 = Math.pow(10, Math.floor(Math.log10(Math.abs(step0))));
    const err = step0 / pow10;
    let step;
    if(err >= 5) step = 5 * pow10;
    else if(err >= 2) step = 2 * pow10;
    else step = 1 * pow10;
    const niceMin = Math.floor(min / step) * step;
    const niceMax = Math.ceil(max / step) * step;
    const ticks = [];
    for(let v = niceMin; v <= niceMax + step*0.5; v += step) ticks.push(v);
    return {min:niceMin, max:niceMax, ticks};
  }

  function drawTitle(ctx, w, text){
    ctx.save();
    ctx.fillStyle = '#111827';
    ctx.font = '700 14px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    ctx.fillText(text, 12, 20);
    ctx.restore();
  }

  function wrapText(ctx, text, maxWidth){
    const words = String(text).split(/\s+/);
    const lines = [];
    let line = '';
    for(const w of words){
      const test = line ? (line + ' ' + w) : w;
      if(ctx.measureText(test).width <= maxWidth) line = test;
      else {
        if(line) lines.push(line);
        line = w;
      }
    }
    if(line) lines.push(line);
    return lines;
  }

  function drawAxisLabels(ctx, w, h, pad, xLabel, yLabel){
    ctx.save();
    ctx.fillStyle = '#4B5563';
    ctx.font = '11px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    if(xLabel){
      const tw = ctx.measureText(xLabel).width;
      ctx.fillText(xLabel, pad + (w - pad*2 - tw)/2, h - 8);
    }
    if(yLabel){
      ctx.translate(12, pad + (h - pad*2)/2);
      ctx.rotate(-Math.PI/2);
      const tw2 = ctx.measureText(yLabel).width;
      ctx.fillText(yLabel, -tw2/2, 0);
    }
    ctx.restore();
  }

  function drawYAxisTicks(ctx, w, h, pad, tinfo, formatter){
    ctx.save();
    ctx.strokeStyle = '#E5E7EB';
    ctx.fillStyle = '#6B7280';
    ctx.lineWidth = 1;
    ctx.font = '11px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    const innerH = h - pad*2;
    const denom = (tinfo.max - tinfo.min) || 1;
    tinfo.ticks.forEach(v => {
      const y = pad + (tinfo.max - v) / denom * innerH;
      ctx.beginPath();
      ctx.moveTo(pad, y);
      ctx.lineTo(w - pad, y);
      ctx.stroke();
      const label = formatter ? formatter(v) : String(v);
      ctx.fillText(label, 6, y + 4);
    });
    ctx.restore();
  }

  function drawLegend(ctx, items, x, y){
    ctx.save();
    ctx.font = '11px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    ctx.fillStyle = '#374151';
    let cx = x;
    items.forEach(it => {
      ctx.fillStyle = it.color;
      ctx.fillRect(cx, y-9, 10, 10);
      ctx.fillStyle = '#374151';
      ctx.fillText(it.label, cx + 14, y);
      cx += 14 + ctx.measureText(it.label).width + 16;
    });
    ctx.restore();
  }

  function drawAxes(ctx, w, h, pad){
    ctx.strokeStyle = '#D1D5DB';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, pad);
    ctx.lineTo(pad, h-pad);
    ctx.lineTo(w-pad, h-pad);
    ctx.stroke();
  }

  function drawNpvBar(canvasId){
    if(!state.analysis) return;

    const all = state.analysis.all
      .filter(r => r.isControl !== true)
      .filter(r => r.dNpv !== null && isFinite(r.dNpv));

    const rows = all.slice().sort((a,b)=> (b.dNpv??-Infinity)-(a.dNpv??-Infinity)).slice(0, 10);
    const desiredH = Math.min(900, 140 + rows.length * 34);
    const pack = canvasCtx(canvasId, desiredH);
    if(!pack) return;
    const {ctx, w, h} = pack;

    drawTitle(ctx, w, 'Net benefit compared to control (top 10 treatments)');
    if(!rows.length){
      ctx.fillStyle = '#374151';
      ctx.fillText('No treatment results to plot yet. Run analysis first.', 12, 50);
      return;
    }

    const padL = 232;
    const padR = 28;
    const padT = 56;
    const padB = 52;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;
    const vals = rows.map(r => r.dNpv);
    const tinfo = niceTicks(Math.min(...vals, 0), Math.max(...vals, 0), 5);
    const denom = (tinfo.max - tinfo.min) || 1;

    // Grid and tick labels
    ctx.save();
    ctx.strokeStyle = '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#6B7280';
    ctx.font = '11px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    tinfo.ticks.forEach(v => {
      const x = padL + (v - tinfo.min) / denom * innerW;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + innerH);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText('$' + Math.round(v).toLocaleString(), x, padT + innerH + 22);
    });
    ctx.restore();

    // Zero line
    const x0 = padL + (0 - tinfo.min) / denom * innerW;
    ctx.save();
    ctx.strokeStyle = '#9CA3AF';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, padT);
    ctx.lineTo(x0, padT + innerH);
    ctx.stroke();
    ctx.restore();

    const rowH = Math.max(20, innerH / rows.length);
    rows.forEach((r, i) => {
      const y = padT + i * rowH + 6;
      const barH = Math.max(12, rowH - 12);
      const xV = padL + (r.dNpv - tinfo.min) / denom * innerW;
      const left = Math.min(x0, xV);
      const width = Math.max(1, Math.abs(xV - x0));
      ctx.fillStyle = r.dNpv >= 0 ? '#2563EB' : '#B91C1C';
      ctx.fillRect(left, y, width, barH);

      // Treatment name (wrapped)
      ctx.save();
      ctx.font = '12px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
      ctx.fillStyle = '#111827';
      ctx.textAlign = 'right';
      const lines = wrapText(ctx, String(r.treatment), padL - 18).slice(0, 2);
      const baseY = y + barH/2 + (lines.length === 2 ? -4 : 4);
      lines.forEach((ln,k)=> ctx.fillText(ln, padL - 12, baseY + k*14));

      // Value label
      ctx.textAlign = 'left';
      ctx.fillStyle = '#374151';
      const valTxt = (r.dNpv >= 0 ? '+' : '') + '$' + Math.round(r.dNpv).toLocaleString();
      const xLabel = Math.min(w - padR - 6, left + width + 10);
      ctx.fillText(valTxt, xLabel, y + barH/2 + 4);
      ctx.restore();
    });

    // Axis label
    ctx.save();
    ctx.fillStyle = '#4B5563';
    ctx.font = '11px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Net benefit relative to control ($ per ha, present value)', padL + innerW/2, h - 14);
    ctx.restore();
  }

  function drawBenefitsCosts(canvasId){
    if(!state.analysis) return;

    const all = state.analysis.all
      .filter(r => r.pvBenefit !== null && r.pvCost !== null)
      .slice()
      .sort((a,b)=> (b.npv??-Infinity)-(a.npv??-Infinity));

    const rows = all.slice(0, 10);
    const desiredH = Math.min(900, 140 + rows.length * 34);
    const pack = canvasCtx(canvasId, desiredH);
    if(!pack) return;
    const {ctx, w, h} = pack;

    drawTitle(ctx, w, 'Benefits and costs (present value, top 10 treatments)');
    if(!rows.length){
      ctx.fillStyle = '#374151';
      ctx.fillText('No results to plot yet. Run analysis first.', 12, 50);
      return;
    }

    const padL = 232;
    const padR = 28;
    const padT = 56;
    const padB = 52;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;
    const maxV = Math.max(...rows.map(r => Math.max(r.pvBenefit, r.pvCost)));
    const tinfo = niceTicks(0, maxV, 5);
    const denom = (tinfo.max - tinfo.min) || 1;

    // grid
    ctx.save();
    ctx.strokeStyle = '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#6B7280';
    ctx.font = '11px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    tinfo.ticks.forEach(v => {
      const x = padL + (v - tinfo.min) / denom * innerW;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + innerH);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText('$' + Math.round(v).toLocaleString(), x, padT + innerH + 22);
    });
    ctx.restore();

    drawLegend(ctx, [
      {label:'Benefits', color:'#93C5FD'},
      {label:'Costs', color:'#0B4A8B'}
    ], padL, padT - 18);

    const rowH = Math.max(20, innerH / rows.length);
    rows.forEach((r, i) => {
      const y = padT + i * rowH + 6;
      const barH = Math.max(12, rowH - 12);
      const bW = (r.pvBenefit / (tinfo.max || 1)) * innerW;
      const cW = (r.pvCost / (tinfo.max || 1)) * innerW;
      ctx.fillStyle = '#93C5FD';
      ctx.fillRect(padL, y, Math.max(1, bW), barH);
      ctx.fillStyle = '#0B4A8B';
      ctx.fillRect(padL, y + barH*0.58, Math.max(1, cW), Math.max(2, barH*0.42));

      ctx.save();
      ctx.font = '12px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
      ctx.fillStyle = '#111827';
      ctx.textAlign = 'right';
      const lines = wrapText(ctx, String(r.treatment), padL - 18).slice(0, 2);
      const baseY = y + barH/2 + (lines.length === 2 ? -4 : 4);
      lines.forEach((ln,k)=> ctx.fillText(ln, padL - 12, baseY + k*14));

      ctx.textAlign = 'left';
      ctx.fillStyle = '#374151';
      ctx.fillText('B $' + Math.round(r.pvBenefit).toLocaleString(), padL + Math.min(innerW - 150, bW + 10), y + 14);
      ctx.fillText('C $' + Math.round(r.pvCost).toLocaleString(), padL + Math.min(innerW - 150, cW + 10), y + barH - 2);
      ctx.restore();
    });

    ctx.save();
    ctx.fillStyle = '#4B5563';
    ctx.font = '11px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Present value ($ per ha)', padL + innerW/2, h - 14);
    ctx.restore();
  }

  function drawScatter(canvasId){
    const pack = canvasCtx(canvasId);
    if(!pack) return;
    const {ctx, w, h} = pack;
    const pad = 56;
    drawTitle(ctx, w, 'Mean yield versus mean cost');
    drawAxes(ctx,w,h,pad);

    const rows = state.analysis.all.filter(r => r.meanYield !== null && r.meanCost !== null);
    if(!rows.length){
      ctx.fillText('No data to plot.', pad, pad+14);
      return;
    }
    const minX = Math.min(...rows.map(r => r.meanCost));
    const maxX = Math.max(...rows.map(r => r.meanCost));
    const minY = Math.min(...rows.map(r => r.meanYield));
    const maxY = Math.max(...rows.map(r => r.meanYield));
    const xTicks = niceTicks(minX, maxX, 4);
    const yTicks = niceTicks(minY, maxY, 5);
    drawYAxisTicks(ctx, w, h, pad, yTicks, (v)=> v.toFixed(1));

    // x ticks
    ctx.save();
    ctx.strokeStyle = '#E5E7EB';
    ctx.fillStyle = '#6B7280';
    ctx.lineWidth = 1;
    ctx.font = '11px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    const innerW = w - pad*2;
    const innerH = h - pad*2;
    const xDen = (xTicks.max - xTicks.min) || 1;
    xTicks.ticks.forEach(v => {
      const x = pad + (v - xTicks.min) / xDen * innerW;
      ctx.beginPath();
      ctx.moveTo(x, h - pad);
      ctx.lineTo(x, pad);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText('$' + Math.round(v).toLocaleString(), x, h - pad + 16);
    });
    ctx.restore();

    const sx = (xTicks.max-xTicks.min)||1;
    const sy = (yTicks.max-yTicks.min)||1;

    rows.forEach(r => {
      const x = pad + (r.meanCost - xTicks.min) / sx * innerW;
      const y = pad + (yTicks.max - r.meanYield) / sy * innerH;
      ctx.fillStyle = r.isControl ? '#0B4A8B' : '#2563EB';
      ctx.beginPath();
      ctx.arc(x, y, r.isControl ? 5 : 4, 0, Math.PI*2);
      ctx.fill();

      // highlight control point
      if(r.isControl){
        ctx.strokeStyle = '#0B4A8B';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, 7, 0, Math.PI*2);
        ctx.stroke();
      }
    });

    drawLegend(ctx, [
      {label:'Control', color:'#0B4A8B'},
      {label:'Treatment', color:'#2563EB'}
    ], pad, pad-18);
    drawAxisLabels(ctx, w, h, pad, 'Total cost ($ per ha, mean)', 'Yield (t per ha, mean)');
  }

  function drawSpread(canvasId){
    const aggsAll = aggregateByTreatment(state.cleanedRows)
      .filter(a => a.yields && a.yields.length)
      .slice();

    // Focus on the control and the most relevant treatments to keep labels readable.
    aggsAll.sort((a,b)=> (b.meanYield??-Infinity)-(a.meanYield??-Infinity));
    const aggs = aggsAll.slice(0, 10);
    const desiredH = Math.min(900, 140 + aggs.length * 34);
    const pack = canvasCtx(canvasId, desiredH);
    if(!pack) return;
    const {ctx, w, h} = pack;

    drawTitle(ctx, w, 'Replicate yield range (min to max, with mean)');
    if(!aggs.length){
      ctx.fillStyle = '#374151';
      ctx.fillText('No replicate yield values to plot.', 12, 50);
      return;
    }

    const mins = aggs.map(a => Math.min(...a.yields));
    const maxs = aggs.map(a => Math.max(...a.yields));
    const minY = Math.min(...mins);
    const maxY = Math.max(...maxs);
    const xTicks = niceTicks(minY, maxY, 5);

    const padL = 232;
    const padR = 28;
    const padT = 56;
    const padB = 52;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;
    const denom = (xTicks.max - xTicks.min) || 1;

    // grid and x tick labels
    ctx.save();
    ctx.strokeStyle = '#E5E7EB';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#6B7280';
    ctx.font = '11px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    xTicks.ticks.forEach(v => {
      const x = padL + (v - xTicks.min) / denom * innerW;
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + innerH);
      ctx.stroke();
      ctx.textAlign = 'center';
      ctx.fillText(v.toFixed(1), x, padT + innerH + 22);
    });
    ctx.restore();

    drawLegend(ctx, [
      {label:'Control', color:'#0B4A8B'},
      {label:'Treatment', color:'#2563EB'}
    ], padL, padT - 18);

    const rowH = Math.max(20, innerH / aggs.length);
    aggs.forEach((a, i) => {
      const y = padT + i * rowH + 6;
      const barH = Math.max(12, rowH - 12);
      const yMin = Math.min(...a.yields);
      const yMax = Math.max(...a.yields);
      const xMin = padL + (yMin - xTicks.min) / denom * innerW;
      const xMax = padL + (yMax - xTicks.min) / denom * innerW;
      const xMean = padL + (a.meanYield - xTicks.min) / denom * innerW;

      ctx.save();
      ctx.strokeStyle = a.isControl ? '#0B4A8B' : '#2563EB';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(xMin, y + barH/2);
      ctx.lineTo(xMax, y + barH/2);
      ctx.stroke();

      ctx.fillStyle = a.isControl ? '#0B4A8B' : '#2563EB';
      ctx.beginPath();
      ctx.arc(xMean, y + barH/2, 4.5, 0, Math.PI*2);
      ctx.fill();

      // treatment label
      ctx.font = '12px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
      ctx.fillStyle = '#111827';
      ctx.textAlign = 'right';
      const lines = wrapText(ctx, String(a.treatment), padL - 18).slice(0, 2);
      const baseY = y + barH/2 + (lines.length === 2 ? -4 : 4);
      lines.forEach((ln,k)=> ctx.fillText(ln, padL - 12, baseY + k*14));
      ctx.restore();
    });

    ctx.save();
    ctx.fillStyle = '#4B5563';
    ctx.font = '11px system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Yield (t per ha)', padL + innerW/2, h - 14);
    ctx.restore();
  }

  // ---------- AI prompt builders (prompt only mode) ----------
  function buildBriefPrompt(){
    if(!state.analysis){
      $('briefPrompt').value = '';
      return;
    }
    const a = state.analysis;
    const top = a.leaderboard[0];
    const lines = [];

    lines.push('You are writing a one-page government policy brief for a grower group and extension audience.');
    lines.push('Use clear headings and short paragraphs. No bullet overload. Include one compact table.');
    lines.push('');
    lines.push('Context');
    lines.push('This brief summarises an economic comparison of trial treatments against a control using replicated plot data.');
    lines.push('');
    lines.push('Assumptions used');
    lines.push(`Grain price: $${a.price} per tonne`);
    lines.push(`Years: ${a.years}`);
    lines.push(`Discount rate: ${(a.r*100).toFixed(1)}%`);
    lines.push(`Reference control: ${a.controlName}`);
    lines.push('');
    lines.push('Key result');
    if(top && a.control){
      lines.push(`Top treatment: ${top.treatment}.`);
      lines.push(`Net present value difference vs control: $${Math.round(top.deltaNpv).toLocaleString()} per hectare.`);
      lines.push(`Interpretation: Under the stated assumptions, this treatment delivers the strongest net economic return relative to the control.`);
    } else {
      lines.push('Top treatment could not be identified. Explain data limitations and what is needed.');
    }
    lines.push('');
    lines.push('Include this table (values are per hectare, present value):');
    lines.push('Rank | Treatment | NPV | Difference vs control | BCR');
    a.leaderboard.slice(0,8).forEach((r, i) => {
      lines.push(`${i+1} | ${r.treatment} | ${Math.round(r.npv).toLocaleString()} | ${r.deltaNpv===null?'':Math.round(r.deltaNpv).toLocaleString()} | ${r.bcr===null?'':r.bcr.toFixed(2)}`);
    });
    lines.push('');
    lines.push('Explain what the numbers mean in plain language for farmers.');
    lines.push('Add a short note on data quality: replicates are averaged, missing optional fields may make results indicative.');
    lines.push('');
    lines.push('Format:');
    lines.push('Title, Key message, What was compared, Results table, What this means for decisions, Notes on assumptions and data quality.');

    $('briefPrompt').value = lines.join('\n');
  }

  function openPromptIn(urlBase){
    const prompt = $('briefPrompt').value || '';
    copyToClipboard(prompt);
    window.open(urlBase, '_blank', 'noopener,noreferrer');
    showToast('Prompt copied. Paste into the new window.', 'success');
  }

  async function copyToClipboard(text){
    try{
      await navigator.clipboard.writeText(text);
      return true;
    }catch(e){
      // fallback
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      return false;
    }
  }

  // ---------- Exports ----------
  function downloadBlob(filename, mime, content){
    const blob = new Blob([content], {type:mime});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(url), 1000);
  }

  function exportCleanedTsv(){
    if(!state.cleanedRows.length){
      showToast('No cleaned data available yet.', 'warn');
      return;
    }
    // Export with original headers plus canonical fields appended (safe)
    const headers = state.headers.length ? state.headers : Object.keys(state.cleanedRows[0]).filter(k=>k!=='__canon');
    const canon = REQUIRED_CANON;
    const outHeaders = [...new Set([...headers, ...canon])];
    const lines = [];
    lines.push(outHeaders.join('\t'));
    for(const r of state.cleanedRows){
      const row = {...r};
      row.treatment_name = r.__canon.treatment_name;
      row.is_control = r.__canon.is_control ? 'TRUE' : 'FALSE';
      row.yield_t_ha = r.__canon.yield_t_ha === null ? '' : String(r.__canon.yield_t_ha);
      row.total_cost_per_ha = r.__canon.total_cost_per_ha === null ? '' : String(r.__canon.total_cost_per_ha);
      const vals = outHeaders.map(h => escapeForTsv(row[h] ?? ''));
      lines.push(vals.join('\t'));
    }
    downloadBlob('cleaned_data.tsv', 'text/tab-separated-values;charset=utf-8', lines.join('\n'));
    showToast('Cleaned data downloaded.', 'success');
  }

  function escapeForTsv(v){
    const s = String(v ?? '');
    return s.replace(/\r?\n/g,' ');
  }

  function exportSummaryCsv(){
    if(!state.analysis){
      showToast('Run analysis first.', 'warn');
      return;
    }
    const headers = ['treatment','is_control','replicates','mean_yield_t_ha','mean_cost_per_ha','pv_benefit','pv_cost','npv','bcr','roi_pct','delta_npv_vs_control'];
    const lines = [headers.join(',')];
    for(const r of state.analysis.all){
      lines.push([
        csv(r.treatment),
        r.isControl ? 'TRUE' : 'FALSE',
        r.n,
        safe(r.meanYield),
        safe(r.meanCost),
        safe(r.pvBenefit),
        safe(r.pvCost),
        safe(r.npv),
        safe(r.bcr),
        safe(r.roi),
        safe(r.deltaNpv)
      ].join(','));
    }
    downloadBlob('summary_table.csv', 'text/csv;charset=utf-8', lines.join('\n'));
    showToast('Summary table downloaded.', 'success');
    function safe(x){ return (x===null||x===undefined||Number.isNaN(Number(x))) ? '' : String(Number(x)); }
    function csv(s){ const t = String(s??''); return `"${t.replace(/"/g,'""')}"`; }
  }

  function exportPolicyBriefDoc(){
    if(!state.analysis){
      showToast('Run analysis first.', 'warn');
      return;
    }
    const a = state.analysis;
    const top = a.leaderboard[0];
    const now = new Date().toISOString().slice(0,10);

    const tableRows = a.leaderboard.slice(0,8).map((r, i) => `
      <tr>
        <td>${i+1}</td>
        <td>${escapeHtml(r.treatment)}</td>
        <td style="text-align:right">$${fmtMoney(r.npv)}</td>
        <td style="text-align:right">${r.deltaNpv===null ? '-' : ('$'+fmtMoney(r.deltaNpv))}</td>
        <td style="text-align:right">${r.bcr===null ? '-' : r.bcr.toFixed(2)}</td>
      </tr>
    `).join('');

    const keyMsg = top ? `Top treatment is <strong>${escapeHtml(top.treatment)}</strong>. Under the stated assumptions, it delivers the strongest net return relative to the control.` : 'Top treatment could not be identified due to missing data.';
    const delta = (top && top.deltaNpv !== null) ? `$${fmtMoney(top.deltaNpv)} per hectare` : 'Not available';

    const html = `
      <html><head><meta charset="utf-8">
      <style>
        body{font-family:Calibri,Arial,sans-serif; color:#111; line-height:1.35}
        h1{font-size:18pt; margin:0 0 6pt}
        h2{font-size:12pt; margin:14pt 0 6pt}
        p{margin:0 0 8pt}
        table{border-collapse:collapse; width:100%; margin-top:8pt}
        th,td{border:1px solid #D1D5DB; padding:6pt; font-size:10pt}
        th{background:#F3F4F6; text-align:left}
        .small{font-size:10pt; color:#444}
        .box{border:1px solid #D1D5DB; padding:10pt; border-radius:8pt; background:#F8FAFC}
      </style>
      </head><body>
        <h1>Economic comparison of trial treatments against a control</h1>
        <p class="small">Generated: ${now}. Results are per hectare, present value over ${a.years} years.</p>

        <div class="box">
          <p><strong>Key message</strong></p>
          <p>${keyMsg}</p>
          <p><strong>Difference vs control (NPV)</strong>: ${delta}.</p>
        </div>

        <h2>What was compared</h2>
        <p>Replicated plot data were averaged within each treatment. Each treatment average was compared to the reference control: <strong>${escapeHtml(a.controlName)}</strong>.</p>

        <h2>Assumptions used</h2>
        <p>Grain price: $${fmtMoney(a.price)} per tonne. Discount rate: ${(a.r*100).toFixed(1)}%. Years: ${a.years}.</p>

        <h2>Top treatments (ranked by NPV)</h2>
        <table>
          <thead><tr>
            <th>Rank</th><th>Treatment</th><th>NPV</th><th>Difference vs control</th><th>BCR</th>
          </tr></thead>
          <tbody>
            ${tableRows}
          </tbody>
        </table>

        <h2>How to read this</h2>
        <p>NPV is the present value of benefits minus costs. A higher NPV indicates a stronger economic result under the stated assumptions. The difference vs control shows the additional value compared with the control practice.</p>

        <h2>Data quality note</h2>
        <p>Where optional fields were missing, the tool still produced results using the available yield and total cost per hectare fields. Review the cleaned data export if a value looks unexpected.</p>

        <p class="small">Tool version: ${TOOL_VERSION}. File: ${escapeHtml(state.fileName)}. Rows: ${state.audit.rowCount}. Treatments: ${state.audit.treatmentCount}.</p>
      </body></html>
    `;

    downloadBlob('policy_brief.doc', 'application/msword;charset=utf-8', html);
    showToast('Policy brief downloaded.', 'success');
  }

  // ---------- Ask the tool ----------
  function answerQuestion(q){
    const s = String(q||'').toLowerCase();
    if(s.includes('leaderboard') && s.includes('empty')){
      if(!state.analysis) return 'Run analysis first. Go to Results and click Run analysis.';
      if(!state.analysis.leaderboard.length) return 'No treatments were detected. Check that at least one row is not marked as control and that treatment_name is filled.';
      return 'The leaderboard is showing available treatments. If it looks wrong, check control selection and numeric fields in the Data tab.';
    }
    if(s.includes('upload') || s.includes('load')){
      if(!state.cleanedRows.length) return 'No data is loaded. Go to Data, choose a TSV or CSV, click Validate, then Upload.';
      return 'Data is loaded. If results look wrong, check the Preview panel for warnings and confirm the control selection.';
    }
    if(s.includes('control')){
      if(!state.referenceControlName) return 'No reference control is set yet. Go to Data and set the control.';
      return `Current reference control is ${state.referenceControlName}. You can change it in the Data tab.`;
    }
    return 'Ask about upload, control, results, leaderboard, or exports. The tool will answer based on current state.';
  }

  // ---------- Validation / Upload flow ----------
  function validateLocalFile(file){
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsText(file);
    });
  }

  function loadFromText(text, fileName){
    state.fileName = fileName || 'uploaded_file';
    state.rawText = text;

    const parsed = parseDelimited(text);
    state.headers = parsed.headers;
    state.rawRows = parsed.rows;

    state.mapping = proposeMapping(state.headers);
    const {cleaned, issues} = cleanRows(state.rawRows, state.mapping);
    state.cleanedRows = cleaned;
    state.issues = issues;

    const counts = computeCounts(state.cleanedRows);
    state.audit = {
      uploadedAt: new Date(),
      rowCount: counts.rows,
      treatmentCount: counts.treatments,
      controlCount: counts.controls
    };

    populateControlSelect(counts.controlNames);
    if(!state.referenceControlName && counts.controlNames.length){
      state.referenceControlName = counts.controlNames[0];
    }
    $('currentControl').textContent = state.referenceControlName || '-';

    updateMeta();
    renderAssumptions();
    renderPreview();
    setStatus('Data loaded. Next: confirm the control and run analysis in Results.');
    const mins = validateMinimum(state.cleanedRows);
    const readiness = mins.length ? 'red' : (REQUIRED_CANON.every(k=>!!state.mapping[k]) ? 'green' : 'amber');
    setReadiness(readiness);
    return { readiness, mins };
  }

  function acceptMapping(){
    // Mapping is already applied in cleanedRows. This button is mainly to confirm.
    showToast('Mapping accepted. You can run analysis.', 'success');
  }

  // ---------- Audit ----------
  function renderAuditTrail(){
    const el = $('auditTrail');
    if(!el) return;
    const up = state.audit.uploadedAt ? state.audit.uploadedAt.toISOString() : '';
    const lines = [];
    lines.push(`Tool version: ${TOOL_VERSION}`);
    lines.push(`File: ${state.fileName}`);
    lines.push(`Uploaded at: ${up}`);
    lines.push(`Rows: ${state.audit.rowCount}`);
    lines.push(`Treatments: ${state.audit.treatmentCount}`);
    lines.push(`Controls: ${state.audit.controlCount}`);
    if(state.analysis){
      lines.push(`Reference control: ${state.analysis.controlName}`);
      lines.push(`Grain price: ${state.analysis.price}`);
      lines.push(`Years: ${state.analysis.years}`);
      lines.push(`Discount rate: ${(state.analysis.r*100).toFixed(1)}%`);
    }
    el.textContent = lines.join('\n');
  }

  // ---------- Init ----------
  async function loadExample(){
    const res = await fetch('example_data.tsv', {cache:'no-store'});
    const text = await res.text();
    loadFromText(text, 'example_data.tsv');
    showToast('Example data loaded.', 'success');
  }

  function wireEvents(){
    $('btnReset').addEventListener('click', async () => {
      await loadExample();
      state.analysis = null;
      $('leaderboardWrap').innerHTML = '';
      $('detailTableWrap').innerHTML = '';
      $('replicateTableWrap').innerHTML = '';
      $('briefPrompt').value = '';
      showToast('Reset complete.', 'success');
      setStatus('Example data loaded. Next: go to Data to upload your file.');
    });

    $('btnLoadExample').addEventListener('click', loadExample);

    $('btnValidateLocal').addEventListener('click', async () => {
      const fi = $('fileInput');
      const file = fi.files && fi.files[0];
      if(!file){
        showToast('Choose a file first.', 'warn');
        return;
      }
      try{
        const text = await validateLocalFile(file);
        loadFromText(text, file.name);
        showToast('Validation complete. Review the preview panel.', 'success');
      }catch(e){
        showToast('Validation failed. Check the file and try again.', 'error');
      }
    });

    $('btnUpload').addEventListener('click', async () => {
      const fi = $('fileInput');
      const file = fi.files && fi.files[0];
      if(!file){
        showToast('Choose a file first.', 'warn');
        return;
      }
      try{
        const text = await validateLocalFile(file);
        const { mins } = loadFromText(text, file.name);
        if(mins.length){
          showToast('Upload complete, but minimum requirements are not met. Check the preview issues.', 'warn');
        }else{
          showToast('Data uploaded successfully. Next: review results.', 'success');
        }
      }catch(e){
        showToast('Upload failed. Check the file and try again.', 'error');
      }
    });

    $('btnAcceptMapping').addEventListener('click', acceptMapping);
    $('btnDownloadCleanedFromPreview').addEventListener('click', exportCleanedTsv);

    $('btnApplySettings').addEventListener('click', () => {
      state.settings.pricePerT = Number($('pricePerT').value);
      state.settings.years = Number($('years').value);
      state.settings.discountPct = Number($('discount').value);
      renderAssumptions();
      showToast('Settings applied.', 'success');
      renderAuditTrail();
    });

    $('btnSetControl').addEventListener('click', () => {
      const sel = $('controlSelect');
      const v = sel.value;
      if(!v){
        showToast('No control is available to select.', 'warn');
        return;
      }
      state.referenceControlName = v;
      $('currentControl').textContent = v;
      $('controlNameResult').textContent = v;
      showToast('Reference control updated.', 'success');
      renderAuditTrail();
    });

    $('btnRun').addEventListener('click', () => {
      runAnalysis();
    });

    const btnRunSensitivity = $('btnRunSensitivity');
    if(btnRunSensitivity){
      btnRunSensitivity.addEventListener('click', runSensitivity);
    }

    $('btnDownloadCleanTsv').addEventListener('click', exportCleanedTsv);
    $('btnDownloadSummaryCsv').addEventListener('click', exportSummaryCsv);
    $('btnDownloadReport').addEventListener('click', exportPolicyBriefDoc);

    $('btnPromptBriefCopilot').addEventListener('click', () => openPromptIn('https://copilot.microsoft.com/'));
    $('btnPromptBriefChatGPT').addEventListener('click', () => openPromptIn('https://chat.openai.com/'));
    $('btnCopyBriefPrompt').addEventListener('click', async () => {
      const ok = await copyToClipboard($('briefPrompt').value || '');
      showToast(ok ? 'Prompt copied.' : 'Prompt copied.', 'success');
    });

    $('btnAsk').addEventListener('click', () => {
      const q = $('askInput').value;
      $('askAnswer').textContent = answerQuestion(q);
    });

    // Set default settings in inputs
    $('pricePerT').value = String(state.settings.pricePerT);
    $('years').value = String(state.settings.years);
    $('discount').value = String(state.settings.discountPct);

    // No charts in this build. Keep resize handler unused to avoid extra work.
  }

  document.addEventListener('DOMContentLoaded', async () => {
    initTabs();
    initTooltips();
    wireEvents();
    await loadExample();
    renderAssumptions();
    buildBriefPrompt();
    updateMeta();
    // Run once so first time users see complete example outputs (no blank results or plots).
    runAnalysis();
  });

})();
