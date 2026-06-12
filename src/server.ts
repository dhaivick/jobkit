import http from 'node:http';
import { URL } from 'node:url';
import { readFileSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scrapeJobs } from './index.js';
import { JobBoard, Country, JobPost } from './types/index.js';
import { generateResumePdf, generateCoverLetterPdf, answerQuestion } from './resume.js';
import { saveJobs, setStatus, setNotes, getPipeline, saveResume, getPipelineStatuses, getSkillsFrequency, PipelineStatus, addCareerPage, getCareerPages, deleteCareerPage, markCareerPageScraped, saveCareerJobs, getCareerJobs, addManualJob, getDashboardStats, getResumeHistory, getResumeInsights } from './db.js';
import { scrapeCareerPage } from './scrapers/career-page.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const PORT = 3000;
const CACHE_TTL_MS = 30 * 60 * 1000;

interface CacheEntry {
  jobs: JobPost[];
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

async function scrapeOneTerm(searchTerm: string, filter: string, resultsWanted: number): Promise<JobPost[]> {
  const settled = (results: PromiseSettledResult<JobPost[]>[]) => {
    const jobs: JobPost[] = [];
    for (const r of results) {
      if (r.status === 'fulfilled') jobs.push(...r.value);
      else console.warn('[scrape] source failed:', r.reason?.message ?? r.reason);
    }
    return jobs;
  };

  const scrapes: Promise<JobPost[]>[] = [];

  if (filter === 'bangalore' || filter === 'both') {
    scrapes.push(
      scrapeJobs({ sites: [JobBoard.LINKEDIN], searchTerm, resultsWanted,
        location: 'Bengaluru, Karnataka, India', country: Country.INDIA, isRemote: false }),
    );
  }

  // Remotive always included — many India-friendly remote roles
  scrapes.push(
    scrapeJobs({ sites: [JobBoard.NAUKRI], searchTerm, resultsWanted, isRemote: true }),
  );

  if (filter === 'remote' || filter === 'both') {
    scrapes.push(
      scrapeJobs({ sites: [JobBoard.LINKEDIN], searchTerm, resultsWanted,
        location: 'India', country: Country.INDIA, isRemote: true }),
    );
  }

  return settled(await Promise.allSettled(scrapes));
}

async function fetchJobs(searchTerms: string[], filter: string, resultsWanted: number): Promise<JobPost[]> {
  const cacheKey = `${searchTerms.join(',')}|${filter}|${resultsWanted}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    console.log(`[cache hit] ${cacheKey} (expires in ${Math.round((cached.expiresAt - Date.now()) / 60000)}m)`);
    return cached.jobs;
  }

  // Run all search terms in parallel
  const results = await Promise.allSettled(
    searchTerms.map(term => scrapeOneTerm(term, filter, resultsWanted))
  );

  const allJobs: JobPost[] = [];
  results.forEach(r => { if (r.status === 'fulfilled') allJobs.push(...r.value); });

  // Deduplicate by id
  const seen = new Set<string>();
  const jobs = allJobs.filter(job => {
    if (seen.has(job.id)) return false;
    seen.add(job.id);
    return true;
  });

  // Sanitize Remotive (naukri) HTML descriptions before caching
  jobs.forEach(j => {
    if (j.site === JobBoard.NAUKRI && j.description) {
      j.description = j.description
        .replace(/<img[^>]*>/gi, '')
        .replace(/(<br\s*\/?>\s*){2,}/gi, '<br>')
        .replace(/<p>(\s|&nbsp;)*<\/p>/gi, '')
        .replace(/(<br\s*\/?>\s*)<\/p>/gi, '</p>');
    }
  });

  cache.set(cacheKey, { jobs, expiresAt: Date.now() + CACHE_TTL_MS });
  const newCount = saveJobs(jobs);
  if (newCount > 0) console.log(`[db] saved ${newCount} new jobs`);
  return jobs;
}

function getGeneratePage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Generate Resume — JobKit</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-gray-50 min-h-screen flex flex-col">

  <header class="bg-white border-b border-gray-200">
    <div class="max-w-3xl mx-auto px-6 py-4 flex items-center justify-between">
      <div class="flex items-center gap-3">
        <a href="/" class="flex items-center gap-2 text-gray-500 hover:text-gray-800 text-sm">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"/>
          </svg>
          Back to Search
        </a>
      </div>
      <div class="flex items-center gap-2">
        <svg class="w-5 h-5 text-violet-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
            d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z"/>
        </svg>
        <span class="font-semibold text-gray-900">Resume Generator</span>
      </div>
    </div>
  </header>

  <main class="flex-1 max-w-3xl mx-auto w-full px-6 py-10 flex flex-col gap-6">

    <!-- Idle state -->
    <div id="idleState">
      <h1 class="text-2xl font-bold text-gray-900 mb-1">Tailor your resume</h1>
      <p class="text-sm text-gray-500 mb-6">Paste the full job description below. Claude will read it and produce a one-page tailored PDF.</p>

      <form id="generateForm" class="flex flex-col gap-4">
        <textarea id="jdInput" rows="16" required
          placeholder="Paste the full job description here…"
          class="w-full border border-gray-300 rounded-xl px-4 py-3 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-violet-500 resize-y leading-relaxed font-mono"></textarea>

        <div class="flex items-center justify-between">
          <div class="flex flex-col gap-1">
            <span class="text-xs text-gray-500 font-medium">Document type</span>
            <div class="flex rounded-lg border border-gray-200 overflow-hidden text-sm font-medium w-fit">
              <button type="button" onclick="setGenType('resume')" id="gtype-resume"
                class="px-4 py-2 bg-violet-600 text-white">Resume</button>
              <button type="button" onclick="setGenType('cover-letter')" id="gtype-cover-letter"
                class="px-4 py-2 bg-white text-gray-600 hover:bg-gray-50 border-l border-gray-200">Cover Letter</button>
              <button type="button" onclick="setGenType('both')" id="gtype-both"
                class="px-4 py-2 bg-white text-gray-600 hover:bg-gray-50 border-l border-gray-200">Both</button>
            </div>
            <p id="genTypeHint" class="text-xs text-gray-400">1-page tailored resume</p>
          </div>
          <button type="submit" id="generateBtn"
            class="bg-violet-600 hover:bg-violet-700 active:bg-violet-800 text-white font-semibold px-8 py-3 rounded-xl text-sm transition-colors self-end">
            Generate →
          </button>
        </div>
      </form>
    </div>

    <!-- Loading state -->
    <div id="loadingState" class="hidden flex-col items-center justify-center py-24 gap-5 text-center">
      <div class="relative">
        <svg class="animate-spin w-12 h-12 text-violet-200" fill="none" viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="3"/>
        </svg>
        <svg class="animate-spin w-12 h-12 text-violet-600 absolute inset-0" fill="none" viewBox="0 0 24 24">
          <path fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
        </svg>
      </div>
      <div>
        <p class="text-base font-semibold text-gray-800">Claude is tailoring your resume…</p>
        <p class="text-sm text-gray-400 mt-1">This usually takes 30–60 seconds</p>
      </div>
      <div id="loadingSteps" class="text-xs text-gray-400 space-y-1 mt-2"></div>
    </div>

    <!-- Q&A section (always visible) -->
    <div class="border border-gray-200 rounded-2xl p-6 flex flex-col gap-4">
      <div>
        <h2 class="text-sm font-semibold text-gray-800">Application Q&amp;A</h2>
        <p class="text-xs text-gray-400 mt-0.5">Paste any form question — get a tailored answer using the JD above</p>
      </div>
      <textarea id="genQuestion" rows="3"
        placeholder="e.g. Why do you want to work here? / Describe a time you improved system performance."
        class="w-full border border-gray-300 rounded-xl px-4 py-3 text-sm text-gray-800 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"></textarea>
      <div class="flex justify-end">
        <button onclick="genAnswerQuestion()" id="genAnswerBtn"
          class="bg-blue-600 hover:bg-blue-700 text-white font-medium px-5 py-2 rounded-xl text-sm">
          Get Answer
        </button>
      </div>
      <div id="genAnswerBox" class="hidden flex flex-col gap-2">
        <textarea id="genAnswerText" rows="7" readonly
          class="w-full border border-gray-200 rounded-xl px-4 py-3 text-sm text-gray-800 bg-gray-50 resize-none focus:outline-none leading-relaxed"></textarea>
        <div class="flex items-center justify-between">
          <span id="genCopyFeedback" class="text-xs text-green-600 hidden">Copied!</span>
          <button onclick="copyGenAnswer()"
            class="ml-auto text-sm font-medium text-blue-600 hover:underline">Copy to clipboard</button>
        </div>
      </div>
    </div>

    <!-- Success state -->
    <div id="successState" class="hidden flex-col items-center justify-center py-20 gap-5 text-center">
      <div class="w-16 h-16 rounded-full bg-green-100 flex items-center justify-center">
        <svg class="w-8 h-8 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M5 13l4 4L19 7"/>
        </svg>
      </div>
      <div>
        <p class="text-lg font-bold text-gray-900">Resume generated!</p>
        <p id="successFilename" class="text-sm text-gray-500 mt-1 font-mono"></p>
      </div>
      <div class="flex gap-3 mt-2 flex-wrap justify-center">
        <a id="resumeLink" href="#" target="_blank"
          class="bg-violet-600 hover:bg-violet-700 text-white font-semibold px-6 py-2.5 rounded-xl text-sm hidden">
          Open Resume →
        </a>
        <a id="coverLetterLink" href="#" target="_blank"
          class="bg-indigo-600 hover:bg-indigo-700 text-white font-semibold px-6 py-2.5 rounded-xl text-sm hidden">
          Open Cover Letter →
        </a>
        <button onclick="reset()"
          class="border border-gray-300 hover:border-gray-400 text-gray-700 font-medium px-6 py-2.5 rounded-xl text-sm">
          Generate another
        </button>
      </div>

      <!-- Track this application -->
      <div class="w-full max-w-md border border-gray-200 rounded-2xl p-5 text-left mt-2">
        <h3 class="text-sm font-semibold text-gray-800 mb-3">Track this Application</h3>
        <form id="trackForm" class="flex flex-col gap-3">
          <div class="grid grid-cols-2 gap-3">
            <div class="flex flex-col gap-1">
              <label class="text-xs font-medium text-gray-500">Company</label>
              <input id="tCompany" type="text" required
                class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-xs font-medium text-gray-500">Role</label>
              <input id="tRole" type="text" required
                class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
          </div>
          <input id="tUrl" type="url" placeholder="Job URL (optional)"
            class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
          <div class="grid grid-cols-2 gap-3">
            <div class="flex flex-col gap-1">
              <label class="text-xs font-medium text-gray-500">Status</label>
              <select id="tStatus"
                class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
                <option value="applied" selected>Applied</option>
                <option value="saved">Saved</option>
                <option value="screening">Screening</option>
                <option value="interview">Interview</option>
              </select>
            </div>
            <div class="flex flex-col gap-1">
              <label class="text-xs font-medium text-gray-500">Date Applied</label>
              <input id="tDate" type="date"
                class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
            </div>
          </div>
          <button type="submit" id="tSubmitBtn"
            class="bg-blue-600 hover:bg-blue-700 text-white font-semibold py-2.5 rounded-xl text-sm">
            Save to Pipeline
          </button>
          <p id="tSavedMsg" class="text-xs text-center text-green-600 hidden">
            Saved! <a href="/" class="underline">View in Pipeline →</a>
          </p>
        </form>
      </div>
    </div>

    <!-- Error state -->
    <div id="errorState" class="hidden bg-red-50 border border-red-200 rounded-xl p-5">
      <p class="text-sm font-semibold text-red-700 mb-1">Generation failed</p>
      <p id="errorMsg" class="text-xs text-red-600 font-mono whitespace-pre-wrap"></p>
      <button onclick="reset()" class="mt-3 text-xs font-medium text-red-600 hover:underline">Try again</button>
    </div>

  </main>

<script>
  let genType = 'resume';
  const TYPE_HINTS = {
    resume:         '1-page tailored resume',
    'cover-letter': 'Personalised cover letter',
    both:           'Both — takes 2× longer',
  };

  function setGenType(t) {
    genType = t;
    ['resume','cover-letter','both'].forEach(id => {
      const btn = document.getElementById('gtype-' + id);
      btn.className = id === t
        ? 'px-4 py-2 bg-violet-600 text-white text-sm font-medium'
        : 'px-4 py-2 bg-white text-gray-600 hover:bg-gray-50 border-l border-gray-200 text-sm font-medium';
    });
    document.getElementById('genTypeHint').textContent = TYPE_HINTS[t];
  }

  const STEPS = {
    resume:         ['Reading job description…','Identifying key requirements…','Tailoring experience bullets…','Adjusting skills section…','Rendering PDF…'],
    'cover-letter': ['Reading job description…','Researching company & role…','Crafting opening hook…','Writing body paragraphs…','Rendering PDF…'],
    both:           ['Reading job description…','Generating tailored resume…','Writing cover letter…','Rendering both PDFs…','Almost done…'],
  };

  function showState(name) {
    ['idle','loading','success','error'].forEach(s =>
      document.getElementById(s + 'State').classList.toggle('hidden', s !== name)
    );
    if (name === 'loading') animateSteps();
  }

  let stepTimer = null;
  function animateSteps() {
    const el = document.getElementById('loadingSteps');
    const steps = STEPS[genType] || STEPS.resume;
    let i = 0;
    el.innerHTML = '';
    clearInterval(stepTimer);
    stepTimer = setInterval(() => {
      if (i < steps.length) { el.innerHTML += '<p>' + steps[i] + '</p>'; i++; }
      else clearInterval(stepTimer);
    }, genType === 'both' ? 20000 : 10000);
  }

  function reset() {
    clearInterval(stepTimer);
    document.getElementById('jdInput').value = '';
    showState('idle');
  }

  document.getElementById('generateForm').addEventListener('submit', async e => {
    e.preventDefault();
    const jd = document.getElementById('jdInput').value.trim();
    if (!jd) return;
    showState('loading');
    try {
      const res = await fetch('/api/resume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jd, type: genType }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Server error');

      const label = data.filename && data.coverLetterFilename ? 'Resume + Cover Letter generated'
                  : data.coverLetterFilename ? 'Cover Letter generated' : 'Resume generated';
      document.getElementById('successFilename').textContent = label;

      const resumeLink      = document.getElementById('resumeLink');
      const coverLetterLink = document.getElementById('coverLetterLink');

      if (data.filename) {
        resumeLink.href = '/resumes/' + encodeURIComponent(data.filename);
        resumeLink.classList.remove('hidden');
        window.open(resumeLink.href, '_blank');
      }
      if (data.coverLetterFilename) {
        coverLetterLink.href = '/resumes/' + encodeURIComponent(data.coverLetterFilename);
        coverLetterLink.classList.remove('hidden');
        window.open(coverLetterLink.href, '_blank');
      }

      // Pre-fill track form
      document.getElementById('tCompany').value = data.targetCompany || '';
      document.getElementById('tRole').value    = data.targetRole    || '';
      document.getElementById('tDate').value    = new Date().toISOString().slice(0, 10);
      document.getElementById('tSavedMsg').classList.add('hidden');
      document.getElementById('tSubmitBtn').textContent = 'Save to Pipeline';
      document.getElementById('tSubmitBtn').disabled = false;

      showState('success');
    } catch (err) {
      document.getElementById('errorMsg').textContent = err.message;
      showState('error');
    }
  });

  // Track form submit
  document.getElementById('trackForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = document.getElementById('tSubmitBtn');
    btn.textContent = 'Saving…'; btn.disabled = true;
    try {
      const res = await fetch('/api/manual-job', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company:   document.getElementById('tCompany').value.trim(),
          title:     document.getElementById('tRole').value.trim(),
          jobUrl:    document.getElementById('tUrl').value.trim(),
          status:    document.getElementById('tStatus').value,
          appliedAt: document.getElementById('tDate').value,
        }),
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error); }
      document.getElementById('tSavedMsg').classList.remove('hidden');
      btn.textContent = '✓ Saved';
    } catch (err) {
      alert('Error: ' + err.message);
      btn.textContent = 'Save to Pipeline'; btn.disabled = false;
    }
  });

  // Q&A
  async function genAnswerQuestion() {
    const question = document.getElementById('genQuestion').value.trim();
    const jd       = document.getElementById('jdInput').value.trim();
    if (!question) return;
    const btn = document.getElementById('genAnswerBtn');
    btn.textContent = 'Generating…'; btn.disabled = true;
    try {
      const res = await fetch('/api/answer-question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jd, question }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Server error');
      document.getElementById('genAnswerText').value = data.answer;
      document.getElementById('genAnswerBox').classList.remove('hidden');
      document.getElementById('genCopyFeedback').classList.add('hidden');
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      btn.textContent = 'Get Answer'; btn.disabled = false;
    }
  }

  function copyGenAnswer() {
    const text = document.getElementById('genAnswerText').value;
    navigator.clipboard.writeText(text).then(() => {
      const fb = document.getElementById('genCopyFeedback');
      fb.classList.remove('hidden');
      setTimeout(() => fb.classList.add('hidden'), 2000);
    });
  }
</script>
</body>
</html>`;
}

function getHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>JobKit</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    .filter-btn { transition: all 0.15s ease; }
    .filter-btn.active { box-shadow: 0 0 0 2px #2563eb; }
    .job-card { transition: box-shadow 0.15s ease; }
    .job-card:hover { box-shadow: 0 4px 20px rgba(0,0,0,0.1); }
    .site-badge { font-size: 0.65rem; letter-spacing: 0.05em; }
    #jdModal { display: none; }
    #jdModal.open { display: flex; }
    #jdContent h1,#jdContent h2,#jdContent h3 { font-weight:600; margin:0.6rem 0 0.2rem; }
    #jdContent ul,#jdContent ol { padding-left:1.25rem; margin:0.4rem 0; }
    #jdContent li { margin-bottom:0.2rem; }
    #jdContent p { margin-bottom:0.35rem; line-height:1.55; }
    #jdContent strong { font-weight:600; }
    #jdContent br + br { display:none; }
  </style>
</head>
<body class="bg-gray-50 min-h-screen">

  <!-- Header -->
  <header class="bg-white border-b border-gray-200 sticky top-0 z-10">
    <div class="max-w-6xl mx-auto px-4 py-4">
      <div class="flex flex-col sm:flex-row items-start sm:items-center gap-3">
        <div class="flex items-center gap-2 shrink-0">
          <svg class="w-7 h-7 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2"
              d="M21 13.255A23.931 23.931 0 0112 15c-3.183 0-6.22-.62-9-1.745M16 6V4a2 2 0 00-2-2h-4a2 2 0 00-2 2v2m4 6h.01M5 20h14a2 2 0 002-2V8a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"/>
          </svg>
          <span class="text-xl font-bold text-gray-900">JobKit</span>
          <div class="flex gap-1 ml-3">
            <button onclick="showTab('search')" id="tab-search"
              class="tab-btn px-3 py-1 rounded-full text-xs font-medium bg-blue-600 text-white">Search</button>
            <a href="/generate" target="_blank"
              class="px-3 py-1 rounded-full text-xs font-medium bg-violet-100 text-violet-700 hover:bg-violet-200 border border-violet-200 whitespace-nowrap">Resume →</a>
            <button onclick="showTab('dashboard')" id="tab-dashboard"
              class="tab-btn px-3 py-1 rounded-full text-xs font-medium bg-white text-gray-600 border border-gray-300 hover:border-blue-400">Dashboard</button>
            <button onclick="showTab('pipeline')" id="tab-pipeline"
              class="tab-btn px-3 py-1 rounded-full text-xs font-medium bg-white text-gray-600 border border-gray-300 hover:border-blue-400">Pipeline</button>
            <button onclick="showTab('skills')" id="tab-skills"
              class="tab-btn px-3 py-1 rounded-full text-xs font-medium bg-white text-gray-600 border border-gray-300 hover:border-blue-400">Skills</button>
            <button onclick="showTab('companies')" id="tab-companies"
              class="tab-btn px-3 py-1 rounded-full text-xs font-medium bg-white text-gray-600 border border-gray-300 hover:border-blue-400">Companies</button>
            <button onclick="showTab('history')" id="tab-history"
              class="tab-btn px-3 py-1 rounded-full text-xs font-medium bg-white text-gray-600 border border-gray-300 hover:border-blue-400">History</button>
          </div>
        </div>

        <!-- Search bar -->
        <form id="searchForm" class="flex gap-2 flex-1 w-full">
          <input
            id="searchInput"
            type="text"
            placeholder="Comma-separated keywords, e.g. software engineer, full stack"
            value="software engineer, full stack"
            class="flex-1 border border-gray-300 rounded-lg px-4 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button type="submit"
            class="bg-blue-600 hover:bg-blue-700 text-white px-5 py-2 rounded-lg text-sm font-medium shrink-0">
            Search
          </button>
        </form>
      </div>

      <!-- Filter row -->
      <div class="flex items-center gap-2 mt-3 flex-wrap">
        <span class="text-xs text-gray-500 font-medium uppercase tracking-wide mr-1">Location</span>
        <button onclick="setFilter('bangalore')" id="btn-bangalore"
          class="filter-btn active px-4 py-1.5 rounded-full text-sm font-medium bg-blue-600 text-white border border-transparent">
          Bengaluru
        </button>
        <button onclick="setFilter('remote')" id="btn-remote"
          class="filter-btn px-4 py-1.5 rounded-full text-sm font-medium bg-white text-gray-700 border border-gray-300 hover:border-blue-400">
          Remote
        </button>
        <button onclick="setFilter('both')" id="btn-both"
          class="filter-btn px-4 py-1.5 rounded-full text-sm font-medium bg-white text-gray-700 border border-gray-300 hover:border-blue-400">
          Both
        </button>

        <div class="ml-auto flex items-center gap-2">
          <label class="text-xs text-gray-500">Results per filter:</label>
          <select id="resultsSelect" class="border border-gray-300 rounded text-sm px-2 py-1 focus:outline-none focus:ring-1 focus:ring-blue-500">
            <option value="10">10</option>
            <option value="20" selected>20</option>
            <option value="30">30</option>
            <option value="50">50</option>
          </select>
        </div>
      </div>
    </div>
  </header>

  <!-- Main -->
  <main class="max-w-6xl mx-auto px-4 py-6">

    <!-- Status bar -->
    <div class="flex items-center justify-between mb-4">
      <div id="statusBar" class="text-sm text-gray-500">Ready to search</div>
      <div id="spinner" class="hidden flex items-center gap-2 text-sm text-blue-600">
        <svg class="animate-spin w-4 h-4" fill="none" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"/>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/>
        </svg>
        Scraping jobs...
      </div>
    </div>

    <!-- Job grid -->
    <div id="jobGrid" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"></div>

    <!-- Empty state -->
    <div id="emptyState" class="hidden text-center py-20 text-gray-400">
      <svg class="w-12 h-12 mx-auto mb-3 opacity-40" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5"
          d="M9.172 16.172a4 4 0 015.656 0M9 10h.01M15 10h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"/>
      </svg>
      <p class="text-lg font-medium">No jobs found</p>
      <p class="text-sm mt-1">Try a different search term or filter</p>
    </div>

    <!-- Dashboard tab -->
    <div id="dashboardView" class="hidden">
      <!-- Stat cards -->
      <div class="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
        <div class="bg-white border border-gray-200 rounded-2xl p-5">
          <p class="text-xs text-gray-400 uppercase tracking-wide font-medium">Total Tracked</p>
          <p id="dTotal" class="text-3xl font-bold text-gray-900 mt-1">—</p>
        </div>
        <div class="bg-white border border-gray-200 rounded-2xl p-5">
          <p class="text-xs text-gray-400 uppercase tracking-wide font-medium">Active</p>
          <p id="dActive" class="text-3xl font-bold text-blue-600 mt-1">—</p>
          <p class="text-xs text-gray-400 mt-0.5">not rejected / ghosted</p>
        </div>
        <div class="bg-white border border-gray-200 rounded-2xl p-5">
          <p class="text-xs text-gray-400 uppercase tracking-wide font-medium">Response Rate</p>
          <p id="dResponseRate" class="text-3xl font-bold text-green-600 mt-1">—</p>
          <p class="text-xs text-gray-400 mt-0.5">of applications sent</p>
        </div>
        <div class="bg-white border border-gray-200 rounded-2xl p-5">
          <p class="text-xs text-gray-400 uppercase tracking-wide font-medium">Avg. Days to Reply</p>
          <p id="dAvgDays" class="text-3xl font-bold text-violet-600 mt-1">—</p>
          <p class="text-xs text-gray-400 mt-0.5">from apply to first response</p>
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
        <!-- Pipeline funnel -->
        <div class="bg-white border border-gray-200 rounded-2xl p-6">
          <h3 class="text-sm font-semibold text-gray-700 mb-4">Application Funnel</h3>
          <div id="funnelChart" class="space-y-2.5"></div>
        </div>

        <!-- Weekly activity -->
        <div class="bg-white border border-gray-200 rounded-2xl p-6">
          <h3 class="text-sm font-semibold text-gray-700 mb-4">Weekly Applications</h3>
          <div id="weeklyChart" class="flex items-end gap-2 h-32"></div>
          <p class="text-xs text-gray-400 mt-2">Last 8 weeks</p>
        </div>
      </div>

      <div class="mt-6 flex justify-end">
        <button onclick="openAddJob()"
          class="bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium px-5 py-2.5 rounded-xl">
          + Track External Application
        </button>
      </div>
    </div>

    <!-- Pipeline tab -->
    <div id="pipelineView" class="hidden">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-base font-semibold text-gray-800">My Pipeline</h2>
        <div class="flex items-center gap-3">
          <span id="pipelineCount" class="text-xs text-gray-400"></span>
          <button onclick="openAddJob()"
            class="bg-blue-600 hover:bg-blue-700 text-white text-xs font-medium px-3 py-1.5 rounded-lg">
            + Add Job
          </button>
        </div>
      </div>
      <div id="pipelineList" class="space-y-2"></div>
      <div id="pipelineEmpty" class="hidden text-center py-20 text-gray-400">
        <p class="text-lg font-medium">No jobs tracked yet</p>
        <p class="text-sm mt-1">Open a job and set its status to add it here</p>
      </div>
    </div>

    <!-- Skills tab -->
    <div id="skillsView" class="hidden">
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-base font-semibold text-gray-800">Skills in Demand</h2>
        <span class="text-xs text-gray-400">across all scraped JDs</span>
      </div>
      <div id="skillsList" class="space-y-2 max-w-2xl"></div>
    </div>

    <!-- Companies tab -->
    <div id="companiesView" class="hidden">
      <div class="flex items-start justify-between mb-4 gap-4 flex-wrap">
        <div>
          <h2 class="text-base font-semibold text-gray-800">Company Career Pages</h2>
          <p class="text-xs text-gray-400 mt-0.5">Paste a Greenhouse, Lever, or any company /careers URL</p>
        </div>
      </div>

      <!-- Add form -->
      <form id="addPageForm" class="flex gap-2 mb-6 flex-wrap">
        <input id="pageCompany" type="text" placeholder="Company name (e.g. Kaseya)"
          class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 w-48" required />
        <input id="pageUrl" type="url" placeholder="https://jobs.lever.co/acme or https://acme.com/careers/jobs"
          class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 flex-1 min-w-64" required />
        <button type="submit"
          class="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-lg text-sm font-medium shrink-0">Add Page</button>
      </form>

      <!-- Saved pages list -->
      <div id="careerPagesList" class="space-y-2 mb-6"></div>

      <!-- Scraped jobs -->
      <div id="careerJobsSection" class="hidden">
        <div class="flex items-center justify-between mb-3">
          <h3 class="text-sm font-semibold text-gray-700">Scraped Openings</h3>
          <span id="careerJobsCount" class="text-xs text-gray-400"></span>
        </div>
        <div id="careerJobsGrid" class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"></div>
      </div>
    </div>

    <!-- History tab -->
    <div id="historyView" class="hidden">

      <!-- Insights panel -->
      <div id="insightsPanel" class="hidden mb-6 bg-white border border-gray-200 rounded-2xl p-6">
        <div class="flex items-center justify-between mb-5">
          <h2 class="text-sm font-semibold text-gray-800">What's Working</h2>
          <span id="insightsMeta" class="text-xs text-gray-400"></span>
        </div>
        <div class="grid grid-cols-3 gap-4 mb-6">
          <div class="bg-gray-50 rounded-xl p-4 text-center">
            <p class="text-2xl font-bold text-gray-900" id="iTotal">—</p>
            <p class="text-xs text-gray-400 mt-0.5">Resumes generated</p>
          </div>
          <div class="bg-green-50 rounded-xl p-4 text-center">
            <p class="text-2xl font-bold text-green-600" id="iWinning">—</p>
            <p class="text-xs text-gray-400 mt-0.5">Got a response</p>
          </div>
          <div class="bg-blue-50 rounded-xl p-4 text-center">
            <p class="text-2xl font-bold text-blue-600" id="iRate">—</p>
            <p class="text-xs text-gray-400 mt-0.5">Response rate</p>
          </div>
        </div>
        <div id="insightsSkills" class="grid grid-cols-1 md:grid-cols-2 gap-6"></div>
        <p id="insightsEmpty" class="hidden text-xs text-gray-400 text-center py-2">
          Not enough outcome data yet — update pipeline statuses after applying to unlock insights.
        </p>
      </div>

      <!-- List -->
      <div class="flex items-center justify-between mb-4">
        <h2 class="text-base font-semibold text-gray-800">Generated Resumes</h2>
        <span id="historyCount" class="text-xs text-gray-400"></span>
      </div>
      <div id="historyList" class="space-y-3"></div>
      <div id="historyEmpty" class="hidden text-center py-20 text-gray-400">
        <p class="text-lg font-medium">No resumes generated yet</p>
        <p class="text-sm mt-1">Use the <a href="/generate" target="_blank" class="text-blue-500 hover:underline">Resume Generator</a> or click Generate on any job</p>
      </div>
    </div>

  </main>

<!-- Add Job Modal -->
<div id="addJobModal" class="fixed inset-0 z-50 bg-black/50 items-center justify-center p-4 hidden">
  <div class="bg-white rounded-2xl shadow-xl w-full max-w-md">
    <div class="flex items-center justify-between px-6 pt-5 pb-4 border-b border-gray-100">
      <h2 class="text-base font-bold text-gray-900">Track External Application</h2>
      <button onclick="closeAddJob()" class="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100">
        <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/>
        </svg>
      </button>
    </div>
    <form id="addJobForm" class="px-6 py-5 flex flex-col gap-4">
      <div class="grid grid-cols-2 gap-3">
        <div class="flex flex-col gap-1">
          <label class="text-xs font-medium text-gray-500">Company *</label>
          <input id="ajCompany" type="text" required placeholder="Kaseya"
            class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
        </div>
        <div class="flex flex-col gap-1">
          <label class="text-xs font-medium text-gray-500">Role *</label>
          <input id="ajTitle" type="text" required placeholder="Software Engineer"
            class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
        </div>
      </div>
      <div class="flex flex-col gap-1">
        <label class="text-xs font-medium text-gray-500">Job URL</label>
        <input id="ajUrl" type="url" placeholder="https://company.com/careers/job-id"
          class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
      </div>
      <div class="grid grid-cols-2 gap-3">
        <div class="flex flex-col gap-1">
          <label class="text-xs font-medium text-gray-500">Location</label>
          <input id="ajLocation" type="text" placeholder="Bengaluru / Remote"
            class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
        </div>
        <div class="flex flex-col gap-1">
          <label class="text-xs font-medium text-gray-500">Status</label>
          <select id="ajStatus"
            class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500">
            <option value="applied" selected>Applied</option>
            <option value="saved">Saved</option>
            <option value="screening">Screening</option>
            <option value="interview">Interview</option>
            <option value="offer">Offer</option>
            <option value="rejected">Rejected</option>
            <option value="ghosted">Ghosted</option>
          </select>
        </div>
      </div>
      <div class="flex flex-col gap-1">
        <label class="text-xs font-medium text-gray-500">Date Applied</label>
        <input id="ajDate" type="date"
          class="border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500" />
      </div>
      <div class="flex justify-end gap-2 pt-1">
        <button type="button" onclick="closeAddJob()"
          class="border border-gray-300 text-gray-600 text-sm font-medium px-4 py-2 rounded-xl hover:border-gray-400">
          Cancel
        </button>
        <button type="submit" id="ajSubmitBtn"
          class="bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium px-5 py-2 rounded-xl">
          Save
        </button>
      </div>
    </form>
  </div>
</div>

<!-- JD Modal -->
<div id="jdModal" class="fixed inset-0 z-50 bg-black/50 items-start justify-center p-4 overflow-y-auto">
  <div class="bg-white rounded-2xl shadow-xl w-full max-w-3xl my-8 flex flex-col">
    <div class="flex items-start justify-between p-6 border-b border-gray-100">
      <div>
        <h2 id="jdTitle" class="text-lg font-bold text-gray-900 leading-snug"></h2>
        <p id="jdCompany" class="text-sm text-gray-500 mt-0.5"></p>
      </div>
      <div class="flex flex-col items-end gap-1 shrink-0 ml-4">
        <div class="flex items-center gap-2">
          <div class="flex rounded-lg border border-gray-200 overflow-hidden text-xs font-medium">
            <button onclick="setDocType('resume')" id="dtype-resume"
              class="px-2.5 py-1.5 bg-violet-600 text-white">Resume</button>
            <button onclick="setDocType('cover-letter')" id="dtype-cover-letter"
              class="px-2.5 py-1.5 bg-white text-gray-600 hover:bg-gray-50">Cover Letter</button>
            <button onclick="setDocType('both')" id="dtype-both"
              class="px-2.5 py-1.5 bg-white text-gray-600 hover:bg-gray-50">Both</button>
          </div>
          <button id="jdResumeBtn" onclick="buildResume()"
            class="text-sm font-medium bg-violet-600 hover:bg-violet-700 text-white px-4 py-1.5 rounded-lg whitespace-nowrap">
            Generate
          </button>
          <a id="jdApplyLink" href="#" target="_blank" rel="noopener noreferrer"
            class="text-sm font-medium bg-blue-600 hover:bg-blue-700 text-white px-4 py-1.5 rounded-lg whitespace-nowrap">
            Apply →
          </a>
          <button onclick="closeModal()"
            class="text-gray-400 hover:text-gray-600 p-1 rounded-lg hover:bg-gray-100">
            <svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12"/>
            </svg>
          </button>
        </div>
        <div id="jdApplyNote" class="text-right"></div>
      </div>
    </div>
    <div id="jdContent" class="p-6 text-sm text-gray-700 leading-relaxed overflow-y-auto max-h-[60vh]"></div>
    <div class="px-6 pb-5 border-t border-gray-100 pt-4 flex flex-col gap-3">
      <div class="flex items-center gap-3">
        <label class="text-xs font-medium text-gray-500 w-16 shrink-0">Status</label>
        <select id="jdStatusSelect" onchange="updateStatus(this.value)"
          class="text-xs border border-gray-300 rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500">
          <option value="">— not tracking —</option>
          <option value="saved">Saved</option>
          <option value="applied">Applied</option>
          <option value="screening">Screening</option>
          <option value="interview">Interview</option>
          <option value="offer">Offer</option>
          <option value="rejected">Rejected</option>
          <option value="ghosted">Ghosted</option>
        </select>
      </div>
      <div class="flex items-start gap-3">
        <label class="text-xs font-medium text-gray-500 w-16 shrink-0 mt-1.5">Notes</label>
        <textarea id="jdNotes" onblur="saveNotes(this.value)" rows="2" placeholder="Interview notes, recruiter name, follow-up date…"
          class="flex-1 text-xs border border-gray-300 rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"></textarea>
      </div>

      <!-- Q&A -->
      <div class="border-t border-gray-100 pt-3">
        <button onclick="toggleQA()" id="qaToggleBtn"
          class="flex items-center gap-1.5 text-xs font-medium text-gray-500 hover:text-gray-800 w-full text-left">
          <svg id="qaChevron" class="w-3.5 h-3.5 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/>
          </svg>
          Application Q&amp;A
          <span class="text-gray-400 font-normal ml-1">— paste a form question, get a tailored answer</span>
        </button>
        <div id="qaPanel" class="hidden mt-3 flex flex-col gap-2">
          <textarea id="jdQuestion" rows="2"
            placeholder="e.g. Why do you want to work here? / Describe a challenging technical problem you solved."
            class="w-full text-xs border border-gray-300 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-none"></textarea>
          <div class="flex justify-end">
            <button onclick="answerJdQuestion()" id="jdAnswerBtn"
              class="text-xs font-medium bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded-lg">
              Get Answer
            </button>
          </div>
          <div id="jdAnswerBox" class="hidden flex flex-col gap-1.5">
            <textarea id="jdAnswerText" rows="6" readonly
              class="w-full text-xs border border-gray-200 rounded-lg px-3 py-2 bg-gray-50 text-gray-800 resize-none focus:outline-none leading-relaxed"></textarea>
            <div class="flex items-center justify-between">
              <span id="jdCopyFeedback" class="text-xs text-green-600 hidden">Copied!</span>
              <button onclick="copyJdAnswer()"
                class="ml-auto text-xs font-medium text-blue-600 hover:underline">Copy to clipboard</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</div>

<script>
  let currentFilter = 'bangalore';
  let currentJobId  = null;

  // ── Tabs ──────────────────────────────────────────────────────────────────
  function showTab(tab) {
    ['search','dashboard','pipeline','skills','companies','history'].forEach(t => {
      const btn = document.getElementById('tab-' + t);
      const isActive = t === tab;
      btn.className = isActive
        ? 'tab-btn px-3 py-1 rounded-full text-xs font-medium bg-blue-600 text-white'
        : 'tab-btn px-3 py-1 rounded-full text-xs font-medium bg-white text-gray-600 border border-gray-300 hover:border-blue-400';
    });
    document.getElementById('jobGrid').closest('main').querySelectorAll(':scope > *').forEach(el => {
      if (!el.id) return;
      el.classList.add('hidden');
    });
    if (tab === 'search') {
      document.getElementById('statusBar').classList.remove('hidden');
      document.getElementById('jobGrid').classList.remove('hidden');
    } else if (tab === 'dashboard') {
      document.getElementById('dashboardView').classList.remove('hidden');
      loadDashboard();
    } else if (tab === 'pipeline') {
      document.getElementById('pipelineView').classList.remove('hidden');
      loadPipeline();
    } else if (tab === 'skills') {
      document.getElementById('skillsView').classList.remove('hidden');
      loadSkills();
    } else if (tab === 'companies') {
      document.getElementById('companiesView').classList.remove('hidden');
      loadCompanies();
    } else if (tab === 'history') {
      document.getElementById('historyView').classList.remove('hidden');
      loadHistory();
    }
  }

  async function loadPipeline() {
    const res = await fetch('/api/pipeline');
    const jobs = await res.json();
    const list = document.getElementById('pipelineList');
    const empty = document.getElementById('pipelineEmpty');
    const count = document.getElementById('pipelineCount');
    count.textContent = jobs.length + ' jobs tracked';
    if (jobs.length === 0) { empty.classList.remove('hidden'); list.innerHTML = ''; return; }
    empty.classList.add('hidden');
    const STATUS_COLORS = {
      saved:'bg-gray-100 text-gray-600', applied:'bg-blue-100 text-blue-700',
      screening:'bg-yellow-100 text-yellow-700', interview:'bg-purple-100 text-purple-700',
      offer:'bg-green-100 text-green-700', rejected:'bg-red-100 text-red-600', ghosted:'bg-gray-100 text-gray-500'
    };
    list.innerHTML = jobs.map(j => \`
      <div class="bg-white border border-gray-200 rounded-xl p-4 flex items-start justify-between gap-4">
        <div class="flex-1 min-w-0">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="font-semibold text-sm text-gray-900">\${j.title}</span>
            <span class="text-xs px-2 py-0.5 rounded-full font-medium \${STATUS_COLORS[j.status] || 'bg-gray-100 text-gray-600'}">\${j.status}</span>
            \${j.resume_filename ? '<span class="text-xs px-2 py-0.5 rounded-full bg-violet-100 text-violet-700 font-medium">resume generated</span>' : ''}
          </div>
          <p class="text-xs text-gray-500 mt-0.5">\${j.company} \${j.location ? '· ' + j.location : ''}</p>
          \${j.notes ? \`<p class="text-xs text-gray-500 mt-1 italic">\${j.notes}</p>\` : ''}
        </div>
        <div class="text-right shrink-0">
          \${j.applied_at ? \`<p class="text-xs text-gray-400">applied \${new Date(j.applied_at).toLocaleDateString()}</p>\` : ''}
          <a href="\${j.job_url}" target="_blank" class="text-xs text-blue-600 hover:underline">View →</a>
        </div>
      </div>
    \`).join('');
  }

  async function loadSkills() {
    const res = await fetch('/api/skills');
    const skills = await res.json();
    const list = document.getElementById('skillsList');
    if (skills.length === 0) { list.innerHTML = '<p class="text-sm text-gray-400">Scrape some jobs first to see skill trends.</p>'; return; }
    const max = skills[0].count;
    list.innerHTML = skills.map(s => \`
      <div class="flex items-center gap-3">
        <span class="text-xs text-gray-700 w-32 shrink-0">\${s.skill}</span>
        <div class="flex-1 bg-gray-100 rounded-full h-2">
          <div class="bg-blue-500 h-2 rounded-full" style="width:\${Math.round(s.count/max*100)}%"></div>
        </div>
        <span class="text-xs text-gray-400 w-8 text-right">\${s.count}</span>
      </div>
    \`).join('');
  }

  function setFilter(filter) {
    currentFilter = filter;
    ['bangalore', 'remote', 'both'].forEach(f => {
      const btn = document.getElementById('btn-' + f);
      if (f === filter) {
        btn.className = 'filter-btn active px-4 py-1.5 rounded-full text-sm font-medium bg-blue-600 text-white border border-transparent';
      } else {
        btn.className = 'filter-btn px-4 py-1.5 rounded-full text-sm font-medium bg-white text-gray-700 border border-gray-300 hover:border-blue-400';
      }
    });
    doSearch();
  }

  function formatSalary(salary) {
    if (!salary) return null;
    const fmt = n => n >= 100000
      ? (n / 100000).toFixed(1).replace(/\\.0$/, '') + 'L'
      : n >= 1000
      ? (n / 1000).toFixed(0) + 'K'
      : n;
    const currency = salary.currency === 'INR' ? '₹' : salary.currency === 'USD' ? '$' : salary.currency + ' ';
    if (salary.min && salary.max) return \`\${currency}\${fmt(salary.min)} – \${fmt(salary.max)}/\${salary.interval}\`;
    if (salary.min) return \`\${currency}\${fmt(salary.min)}+/\${salary.interval}\`;
    if (salary.max) return \`Up to \${currency}\${fmt(salary.max)}/\${salary.interval}\`;
    return null;
  }

  function timeAgo(dateStr) {
    if (!dateStr) return null;
    const diff = Date.now() - new Date(dateStr).getTime();
    const days = Math.floor(diff / 86400000);
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    if (days < 7) return \`\${days}d ago\`;
    if (days < 30) return \`\${Math.floor(days / 7)}w ago\`;
    return \`\${Math.floor(days / 30)}mo ago\`;
  }

  const SITE_COLORS = {
    indeed: 'bg-indigo-100 text-indigo-700',
    linkedin: 'bg-blue-100 text-blue-700',
    glassdoor: 'bg-green-100 text-green-700',
    ziprecruiter: 'bg-orange-100 text-orange-700',
    naukri: 'bg-violet-100 text-violet-700',
    google: 'bg-red-100 text-red-700',
  };
  const SITE_LABELS = { naukri: 'Remotive' };

  const STATUS_BADGE = {
    saved:      'bg-gray-100 text-gray-600',
    applied:    'bg-blue-100 text-blue-700',
    screening:  'bg-yellow-100 text-yellow-700',
    interview:  'bg-purple-100 text-purple-700',
    offer:      'bg-green-100 text-green-700',
    rejected:   'bg-red-100 text-red-600',
    ghosted:    'bg-gray-100 text-gray-500',
  };

  function renderJob(job) {
    const salaryHtml = formatSalary(job.salary)
      ? \`<span class="text-green-700 font-medium text-xs">\${formatSalary(job.salary)}</span>\`
      : '';
    const remoteBadge = job.location?.remote
      ? '<span class="px-2 py-0.5 rounded-full text-xs bg-teal-100 text-teal-700 font-medium">Remote</span>'
      : '';
    const locationText = [job.location?.city, job.location?.state].filter(Boolean).join(', ') || 'Location TBD';
    const siteColor = SITE_COLORS[job.site] || 'bg-gray-100 text-gray-600';
    const postedAgo = timeAgo(job.postedDate);
    const statusBadge = job.pipelineStatus
      ? \`<span class="px-2 py-0.5 rounded-full text-xs font-medium \${STATUS_BADGE[job.pipelineStatus] || 'bg-gray-100 text-gray-600'}">\${job.pipelineStatus}</span>\`
      : '';

    const showArgs = \`'\${job.jobUrl.replace(/'/g,"\\\\'")}','\${job.site}','\${job.title.replace(/'/g,"\\\\'")}','\${job.company.replace(/'/g,"\\\\'")}','\${String(job.id).replace(/'/g,"\\\\'")}'\`;
    return \`
      <div class="job-card bg-white rounded-xl border border-gray-200 p-5 flex flex-col gap-3 cursor-pointer"
           onclick="showJD(\${showArgs})">
        <div class="flex items-start justify-between gap-2">
          <div class="flex-1 min-w-0">
            <h3 class="font-semibold text-gray-900 text-sm leading-snug line-clamp-2">\${job.title}</h3>
            <p class="text-gray-600 text-sm mt-0.5 truncate">\${job.company}</p>
          </div>
          <span class="site-badge px-2 py-1 rounded font-semibold uppercase \${siteColor} shrink-0">\${SITE_LABELS[job.site] || job.site}</span>
        </div>

        <div class="flex flex-wrap items-center gap-1.5">
          <span class="flex items-center gap-1 text-xs text-gray-500">
            <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z"/>
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/>
            </svg>
            \${locationText}
          </span>
          \${remoteBadge}
          \${salaryHtml}
        </div>

        <div class="flex items-center justify-between mt-auto pt-1">
          <div class="flex items-center gap-1.5">
            \${postedAgo ? \`<span class="text-xs text-gray-400">\${postedAgo}</span>\` : ''}
            \${statusBadge}
          </div>
          <div class="flex items-center gap-1">
            <a href="\${job.jobUrl}" target="_blank" rel="noopener noreferrer"
               onclick="event.stopPropagation()"
              class="text-xs font-medium text-blue-600 hover:text-blue-800 hover:underline">
              Apply →
            </a>
          </div>
        </div>
      </div>
    \`;
  }

  async function doSearch() {
    const rawInput = document.getElementById('searchInput').value.trim() || 'software engineer, full stack';
    const searchTerms = rawInput.split(',').map(t => t.trim()).filter(Boolean).join(',');
    const resultsWanted = document.getElementById('resultsSelect').value;
    const grid = document.getElementById('jobGrid');
    const statusBar = document.getElementById('statusBar');
    const spinner = document.getElementById('spinner');
    const emptyState = document.getElementById('emptyState');

    grid.innerHTML = '';
    emptyState.classList.add('hidden');
    spinner.classList.remove('hidden');
    statusBar.textContent = \`Searching for: \${rawInput}...\`;

    try {
      const params = new URLSearchParams({ searchTerms, filter: currentFilter, resultsWanted });
      const res = await fetch('/api/jobs?' + params.toString());
      if (!res.ok) throw new Error('Server error');
      const jobs = await res.json();

      spinner.classList.add('hidden');

      if (jobs.length === 0) {
        emptyState.classList.remove('hidden');
        statusBar.textContent = 'No results found';
        return;
      }

      statusBar.textContent = \`Found \${jobs.length} job\${jobs.length === 1 ? '' : 's'}\`;
      // Store by URL so showJD can look up cached description
      window._jobMap = {};
      jobs.forEach(j => { window._jobMap[j.jobUrl] = j; });
      grid.innerHTML = jobs.map(renderJob).join('');
    } catch (err) {
      spinner.classList.add('hidden');
      statusBar.textContent = 'Error: ' + err.message;
      grid.innerHTML = \`<div class="col-span-3 text-center py-10 text-red-500 text-sm">\${err.message}</div>\`;
    }
  }

  document.getElementById('searchForm').addEventListener('submit', e => {
    e.preventDefault();
    doSearch();
  });

  // Auto-search on load
  doSearch();

  // ── JD Modal ──────────────────────────────────────────────
  const modal = document.getElementById('jdModal');
  const jdContent = document.getElementById('jdContent');
  const jdTitle = document.getElementById('jdTitle');
  const jdCompany = document.getElementById('jdCompany');
  const jdApplyLink = document.getElementById('jdApplyLink');
  const jdApplyNote = document.getElementById('jdApplyNote');

  // Known ATS domains — links to these go directly to the company's application
  const ATS_PATTERNS = [
    'greenhouse.io', 'lever.co', 'workable.com', 'myworkdayjobs.com',
    'ashbyhq.com', 'bamboohr.com', 'smartrecruiters.com', 'icims.com',
    'breezy.hr', 'recruitee.com', 'jobvite.com', 'taleo.net',
    'successfactors.com', 'careers.', 'jobs.', 'apply.',
  ];

  function extractDirectApplyUrl(descHtml) {
    const tmp = document.createElement('div');
    tmp.innerHTML = descHtml;
    const links = Array.from(tmp.querySelectorAll('a[href]'))
      .map(a => a.getAttribute('href'))
      .filter(h => h && h.startsWith('http'));

    // Prefer ATS / career-page links
    const ats = links.find(h => ATS_PATTERNS.some(p => h.includes(p)));
    if (ats) return ats;

    // Fall back to any external link mentioned near "apply" text
    const applyLink = links.find(h =>
      /apply|job|career|position|hiring/i.test(h)
    );
    return applyLink || null;
  }

  function setApplyButton(directUrl, portalUrl, site) {
    if (directUrl && directUrl !== portalUrl) {
      jdApplyLink.href = directUrl;
      jdApplyLink.textContent = 'Apply at Company →';
      jdApplyNote.innerHTML =
        \`<a href="\${portalUrl}" target="_blank" rel="noopener noreferrer"
           class="text-xs text-gray-400 hover:underline">or via \${site}</a>\`;
    } else {
      jdApplyLink.href = portalUrl;
      jdApplyLink.textContent = site === 'linkedin' ? 'Apply via LinkedIn →' : 'Apply →';
      jdApplyNote.innerHTML = site === 'linkedin'
        ? '<span class="text-xs text-gray-400">(redirects to company page)</span>'
        : '';
    }
  }

  function closeModal() { modal.classList.remove('open'); }
  modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModal(); });

  let currentDocType = 'resume';

  window.setDocType = function(type) {
    currentDocType = type;
    ['resume','cover-letter','both'].forEach(t => {
      const btn = document.getElementById('dtype-' + t);
      if (t === type) {
        btn.className = 'px-2.5 py-1.5 bg-violet-600 text-white text-xs font-medium';
      } else {
        btn.className = 'px-2.5 py-1.5 bg-white text-gray-600 hover:bg-gray-50 text-xs font-medium';
      }
    });
  };

  window.buildResume = async function() {
    const btn = document.getElementById('jdResumeBtn');
    const original = btn.textContent;
    const isBoth = currentDocType === 'both';
    btn.textContent = isBoth ? 'Generating both…' : (currentDocType === 'cover-letter' ? 'Generating Cover Letter…' : 'Generating…');
    btn.disabled = true;
    try {
      const jd = document.getElementById('jdContent').innerText.trim();
      if (!jd) throw new Error('No job description loaded yet.');
      const res = await fetch('/api/resume', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jd, jobId: currentJobId, type: currentDocType }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Server error');

      if (data.filename)   window.open('/resumes/' + encodeURIComponent(data.filename),   '_blank');
      if (data.coverLetterFilename) window.open('/resumes/' + encodeURIComponent(data.coverLetterFilename), '_blank');

      btn.textContent = '✓ Done!';
      btn.classList.replace('bg-violet-600', 'bg-green-600');
      btn.classList.replace('hover:bg-violet-700', 'hover:bg-green-700');
      setTimeout(() => closeModal(), 1500);
    } catch (err) {
      alert('Error: ' + err.message);
      btn.textContent = original;
      btn.disabled = false;
    }
  };

  window.updateStatus = async function(status) {
    if (!currentJobId) return;
    await fetch('/api/pipeline', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: currentJobId, status }),
    });
    // Refresh card badge in background
    if (window._jobMap) {
      for (const job of Object.values(window._jobMap)) {
        if (String(job.id) === String(currentJobId)) { job.pipelineStatus = status; break; }
      }
    }
  };

  window.saveNotes = async function(notes) {
    if (!currentJobId) return;
    await fetch('/api/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: currentJobId, notes }),
    });
  };

  // ── JD Modal Q&A ──────────────────────────────────────────────────────────

  window.toggleQA = function() {
    const panel   = document.getElementById('qaPanel');
    const chevron = document.getElementById('qaChevron');
    const open = panel.classList.toggle('hidden');
    chevron.style.transform = open ? '' : 'rotate(90deg)';
  };

  window.answerJdQuestion = async function() {
    const question = document.getElementById('jdQuestion').value.trim();
    const jd       = document.getElementById('jdContent').innerText.trim();
    if (!question) return;
    const btn = document.getElementById('jdAnswerBtn');
    btn.textContent = 'Generating…'; btn.disabled = true;
    try {
      const res = await fetch('/api/answer-question', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jd, question }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Server error');
      document.getElementById('jdAnswerText').value = data.answer;
      document.getElementById('jdAnswerBox').classList.remove('hidden');
      document.getElementById('jdCopyFeedback').classList.add('hidden');
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      btn.textContent = 'Get Answer'; btn.disabled = false;
    }
  };

  window.copyJdAnswer = function() {
    const text = document.getElementById('jdAnswerText').value;
    navigator.clipboard.writeText(text).then(() => {
      const fb = document.getElementById('jdCopyFeedback');
      fb.classList.remove('hidden');
      setTimeout(() => fb.classList.add('hidden'), 2000);
    });
  };

  // Reset Q&A when modal opens
  const _origShowJD = window.showJD;

  // ── Dashboard ─────────────────────────────────────────────────────────────

  async function loadDashboard() {
    const res = await fetch('/api/dashboard');
    const s = await res.json();

    document.getElementById('dTotal').textContent = s.total;
    document.getElementById('dActive').textContent = s.active;
    document.getElementById('dResponseRate').textContent = s.responseRate + '%';
    document.getElementById('dAvgDays').textContent = s.avgDaysToResponse != null ? s.avgDaysToResponse + 'd' : '—';

    // Funnel
    const FUNNEL = [
      { key: 'saved',     label: 'Saved',     color: 'bg-gray-400' },
      { key: 'applied',   label: 'Applied',   color: 'bg-blue-500' },
      { key: 'screening', label: 'Screening', color: 'bg-yellow-500' },
      { key: 'interview', label: 'Interview', color: 'bg-purple-500' },
      { key: 'offer',     label: 'Offer',     color: 'bg-green-500' },
      { key: 'rejected',  label: 'Rejected',  color: 'bg-red-400' },
      { key: 'ghosted',   label: 'Ghosted',   color: 'bg-gray-300' },
    ];
    const maxCount = Math.max(1, ...FUNNEL.map(f => s.statusCounts[f.key] || 0));
    document.getElementById('funnelChart').innerHTML = FUNNEL.map(f => {
      const count = s.statusCounts[f.key] || 0;
      const pct   = Math.round(count / maxCount * 100);
      return \`
        <div class="flex items-center gap-3">
          <span class="text-xs text-gray-500 w-16 shrink-0 text-right">\${f.label}</span>
          <div class="flex-1 bg-gray-100 rounded-full h-4 relative">
            <div class="\${f.color} h-4 rounded-full transition-all" style="width:\${pct}%"></div>
          </div>
          <span class="text-xs font-semibold text-gray-700 w-6 text-right">\${count}</span>
        </div>
      \`;
    }).join('');

    // Weekly bar chart
    const weeks = s.weeklyApplications;
    const maxW  = Math.max(1, ...weeks.map(w => w.count));
    const weekEl = document.getElementById('weeklyChart');
    if (weeks.length === 0) {
      weekEl.innerHTML = '<p class="text-xs text-gray-400 self-center">No application data yet</p>';
    } else {
      weekEl.innerHTML = weeks.map(w => {
        const h = Math.round(w.count / maxW * 100);
        const label = w.week.replace(/\\d{4}-W/, 'W');
        return \`
          <div class="flex flex-col items-center gap-1 flex-1">
            <span class="text-xs font-semibold text-gray-600">\${w.count}</span>
            <div class="w-full bg-blue-500 rounded-t" style="height:\${h}%"></div>
            <span class="text-xs text-gray-400 rotate-0">\${label}</span>
          </div>
        \`;
      }).join('');
    }
  }

  // ── Add Job Modal ──────────────────────────────────────────────────────────

  window.openAddJob = function() {
    // default date to today
    document.getElementById('ajDate').value = new Date().toISOString().slice(0, 10);
    document.getElementById('addJobModal').classList.replace('hidden', 'flex');
  };

  window.closeAddJob = function() {
    document.getElementById('addJobModal').classList.replace('flex', 'hidden');
    document.getElementById('addJobForm').reset();
  };

  document.getElementById('addJobModal').addEventListener('click', e => {
    if (e.target === document.getElementById('addJobModal')) window.closeAddJob();
  });

  document.getElementById('addJobForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = document.getElementById('ajSubmitBtn');
    btn.textContent = 'Saving…'; btn.disabled = true;
    try {
      const res = await fetch('/api/manual-job', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          company:   document.getElementById('ajCompany').value.trim(),
          title:     document.getElementById('ajTitle').value.trim(),
          jobUrl:    document.getElementById('ajUrl').value.trim(),
          location:  document.getElementById('ajLocation').value.trim(),
          status:    document.getElementById('ajStatus').value,
          appliedAt: document.getElementById('ajDate').value,
        }),
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error); }
      window.closeAddJob();
      // Refresh whichever tab is active
      loadDashboard();
      loadPipeline();
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      btn.textContent = 'Save'; btn.disabled = false;
    }
  });

  // ── History ───────────────────────────────────────────────────────────────

  async function loadHistory() {
    const [histRes, insRes] = await Promise.all([
      fetch('/api/resume-history'),
      fetch('/api/resume-insights'),
    ]);
    const entries  = await histRes.json();
    const insights = await insRes.json();

    // ── Insights panel ──────────────────────────────────────────────────────
    const panel = document.getElementById('insightsPanel');
    panel.classList.remove('hidden');
    document.getElementById('iTotal').textContent   = insights.total;
    document.getElementById('iWinning').textContent = insights.winning;
    document.getElementById('iRate').textContent    = insights.responseRate + '%';
    document.getElementById('insightsMeta').textContent =
      insights.losing > 0 ? \`\${insights.losing} no-response · \${insights.pending} pending\` : '';

    const skillsEl = document.getElementById('insightsSkills');
    const emptyEl  = document.getElementById('insightsEmpty');
    if (insights.winningSkills.length === 0 && insights.losingSkills.length === 0) {
      skillsEl.innerHTML = '';
      emptyEl.classList.remove('hidden');
    } else {
      emptyEl.classList.add('hidden');
      function skillBars(skills, color) {
        if (!skills.length) return '<p class="text-xs text-gray-400">No data yet</p>';
        const max = skills[0].count;
        return skills.map(s => \`
          <div class="flex items-center gap-2">
            <span class="text-xs text-gray-600 w-28 shrink-0 truncate">\${s.skill}</span>
            <div class="flex-1 bg-gray-100 rounded-full h-2">
              <div class="\${color} h-2 rounded-full" style="width:\${Math.round(s.count/max*100)}%"></div>
            </div>
            <span class="text-xs text-gray-400 w-4 text-right">\${s.count}</span>
          </div>\`).join('');
      }
      skillsEl.innerHTML = \`
        <div>
          <p class="text-xs font-semibold text-green-700 mb-2">✓ In resumes that got responses</p>
          <div class="space-y-1.5">\${skillBars(insights.winningSkills, 'bg-green-500')}</div>
        </div>
        <div>
          <p class="text-xs font-semibold text-red-500 mb-2">✗ In resumes with no response (14d+)</p>
          <div class="space-y-1.5">\${skillBars(insights.losingSkills, 'bg-red-400')}</div>
        </div>\`;
    }

    // ── Resume list ──────────────────────────────────────────────────────────
    const list  = document.getElementById('historyList');
    const empty = document.getElementById('historyEmpty');
    const count = document.getElementById('historyCount');
    count.textContent = entries.length + ' resumes';

    if (entries.length === 0) {
      list.innerHTML = '';
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    const STATUS_COLORS = {
      saved:'bg-gray-100 text-gray-600', applied:'bg-blue-100 text-blue-700',
      screening:'bg-yellow-100 text-yellow-700', interview:'bg-purple-100 text-purple-700',
      offer:'bg-green-100 text-green-700', rejected:'bg-red-100 text-red-600',
      ghosted:'bg-gray-100 text-gray-500',
    };
    const TYPE_COLORS = { resume:'bg-violet-100 text-violet-700', 'cover-letter':'bg-indigo-100 text-indigo-700', both:'bg-pink-100 text-pink-700' };

    list.innerHTML = entries.map(e => {
      const statusBadge = e.pipeline_status
        ? \`<span class="text-xs px-2 py-0.5 rounded-full font-medium \${STATUS_COLORS[e.pipeline_status] || 'bg-gray-100 text-gray-600'}">\${e.pipeline_status}</span>\`
        : '<span class="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-400">not tracked</span>';
      const typeColor  = TYPE_COLORS[e.doc_type] || TYPE_COLORS.resume;
      const date       = new Date(e.generated_at).toLocaleDateString('en-IN', { day:'numeric', month:'short', year:'numeric' });
      const expandId   = 'h-expand-' + e.id;

      return \`
        <div class="bg-white border border-gray-200 rounded-xl overflow-hidden">
          <div class="flex items-start justify-between p-4 gap-3">
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-2 flex-wrap mb-1">
                <span class="text-sm font-semibold text-gray-900">\${e.target_company || 'Unknown'}</span>
                <span class="text-gray-400 text-xs">—</span>
                <span class="text-sm text-gray-700">\${e.target_role || 'Unknown role'}</span>
                <span class="text-xs px-2 py-0.5 rounded-full font-medium \${typeColor}">\${e.doc_type}</span>
                \${statusBadge}
              </div>
              <p class="text-xs text-gray-400 font-mono truncate">\${e.filename}</p>
              \${e.skills_preview ? \`<p class="text-xs text-gray-500 mt-1">\${e.skills_preview}</p>\` : ''}
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span class="text-xs text-gray-400">\${date}</span>
              <a href="/resumes/\${encodeURIComponent(e.filename)}" target="_blank"
                class="text-xs font-medium text-blue-600 hover:underline">Open →</a>
              <button onclick="document.getElementById('\${expandId}').classList.toggle('hidden')"
                class="text-xs text-gray-400 hover:text-gray-700 px-1">▼</button>
            </div>
          </div>
          <div id="\${expandId}" class="hidden border-t border-gray-100 px-4 py-3 bg-gray-50 space-y-2">
            \${e.top_bullet ? \`<div><p class="text-xs font-medium text-gray-500 mb-1">Top bullet</p><p class="text-xs text-gray-700 leading-relaxed">• \${e.top_bullet}</p></div>\` : ''}
            \${e.jd_snippet ? \`<div><p class="text-xs font-medium text-gray-500 mb-1">JD excerpt</p><p class="text-xs text-gray-500 leading-relaxed line-clamp-3">\${e.jd_snippet}…</p></div>\` : ''}
          </div>
        </div>\`;
    }).join('');
  }

  // ── Companies ─────────────────────────────────────────────────────────────

  async function loadCompanies() {
    const [pagesRes, jobsRes] = await Promise.all([
      fetch('/api/career-pages'),
      fetch('/api/career-jobs'),
    ]);
    const pages = await pagesRes.json();
    const jobs  = await jobsRes.json();
    renderCareerPages(pages);
    renderCareerJobs(jobs);
  }

  function renderCareerPages(pages) {
    const el = document.getElementById('careerPagesList');
    if (pages.length === 0) {
      el.innerHTML = '<p class="text-xs text-gray-400">No company pages added yet.</p>';
      return;
    }
    el.innerHTML = pages.map(p => \`
      <div class="flex items-center gap-3 bg-white border border-gray-200 rounded-xl px-4 py-3">
        <div class="flex-1 min-w-0">
          <span class="font-medium text-sm text-gray-900">\${p.company_name}</span>
          <a href="\${p.url}" target="_blank" class="text-xs text-blue-500 hover:underline ml-2 truncate">\${p.url}</a>
          \${p.last_scraped_at ? \`<span class="text-xs text-gray-400 ml-2">last scraped \${new Date(p.last_scraped_at + 'Z').toLocaleString()}</span>\` : ''}
        </div>
        <button onclick="scrapeCompany(\${p.id}, this)"
          class="text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 rounded-lg shrink-0">Scrape</button>
        <button onclick="removeCompany(\${p.id})"
          class="text-xs font-medium text-red-500 hover:text-red-700 px-2 py-1 shrink-0">Remove</button>
      </div>
    \`).join('');
  }

  function renderCareerJobs(jobs) {
    const section = document.getElementById('careerJobsSection');
    const grid = document.getElementById('careerJobsGrid');
    const count = document.getElementById('careerJobsCount');
    if (jobs.length === 0) { section.classList.add('hidden'); return; }
    section.classList.remove('hidden');
    count.textContent = jobs.length + ' openings';
    grid.innerHTML = jobs.map(j => \`
      <div class="job-card bg-white rounded-xl border border-gray-200 p-5 flex flex-col gap-3">
        <div>
          <h3 class="font-semibold text-gray-900 text-sm leading-snug">\${j.title}</h3>
          <p class="text-gray-500 text-xs mt-0.5">\${j.company}\${j.location ? ' · ' + j.location : ''}</p>
        </div>
        <div class="flex items-center justify-between mt-auto pt-1">
          <span class="text-xs text-gray-400">\${new Date(j.scraped_at).toLocaleDateString()}</span>
          <a href="\${j.job_url}" target="_blank" rel="noopener noreferrer"
            class="text-xs font-medium text-blue-600 hover:underline">View & Apply →</a>
        </div>
      </div>
    \`).join('');
  }

  document.getElementById('addPageForm').addEventListener('submit', async e => {
    e.preventDefault();
    const company = document.getElementById('pageCompany').value.trim();
    const url     = document.getElementById('pageUrl').value.trim();
    const btn = e.target.querySelector('button[type=submit]');
    btn.textContent = 'Adding…'; btn.disabled = true;
    try {
      const res = await fetch('/api/career-pages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ company, url }),
      });
      if (!res.ok) { const d = await res.json(); throw new Error(d.error); }
      document.getElementById('pageCompany').value = '';
      document.getElementById('pageUrl').value = '';
      loadCompanies();
    } catch (err) {
      alert('Error: ' + err.message);
    } finally {
      btn.textContent = 'Add Page'; btn.disabled = false;
    }
  });

  window.removeCompany = async function(id) {
    if (!confirm('Remove this company page?')) return;
    await fetch('/api/career-pages?id=' + id, { method: 'DELETE' });
    loadCompanies();
  };

  window.scrapeCompany = async function(id, btn) {
    const orig = btn.textContent;
    btn.textContent = 'Scraping…'; btn.disabled = true;
    try {
      const res = await fetch('/api/career-pages/scrape', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      btn.textContent = \`✓ \${data.count} jobs\`;
      setTimeout(() => loadCompanies(), 800);
    } catch (err) {
      alert('Scrape error: ' + err.message);
      btn.textContent = orig; btn.disabled = false;
    }
  };

  window.showJD = async function(jobUrl, site, title, company, jobId) {
    currentJobId = jobId || null;
    jdTitle.textContent = title;
    jdCompany.textContent = company;
    jdApplyLink.href = jobUrl;
    jdApplyLink.textContent = 'Apply →';
    jdApplyNote.innerHTML = '';
    const resumeBtn = document.getElementById('jdResumeBtn');
    resumeBtn.textContent = 'Generate';
    resumeBtn.disabled = false;
    resumeBtn.classList.replace('bg-green-600', 'bg-violet-600');
    resumeBtn.classList.replace('hover:bg-green-700', 'hover:bg-violet-700');
    // Reset Q&A panel
    document.getElementById('qaPanel').classList.add('hidden');
    document.getElementById('qaChevron').style.transform = '';
    document.getElementById('jdQuestion').value = '';
    document.getElementById('jdAnswerBox').classList.add('hidden');
    // restore status + notes from cached job
    const cachedJob = window._jobMap && jobUrl && window._jobMap[jobUrl];
    document.getElementById('jdStatusSelect').value = cachedJob?.pipelineStatus || '';
    document.getElementById('jdNotes').value = '';
    modal.classList.add('open');

    // Remotive: description is already fetched, scan it for a direct apply link
    if (cachedJob && cachedJob.description) {
      jdContent.innerHTML = cachedJob.description;
      const directUrl = extractDirectApplyUrl(cachedJob.description);
      setApplyButton(directUrl, jobUrl, site);
      return;
    }

    // LinkedIn (and others): fetch JD from server
    jdContent.innerHTML = '<div class="text-center py-10 text-gray-400">Loading job description...</div>';
    try {
      const params = new URLSearchParams({ jobUrl, site });
      const res = await fetch('/api/jd?' + params.toString());
      if (!res.ok) throw new Error('Could not load description');
      const { html } = await res.json();
      jdContent.innerHTML = html || '<p class="text-gray-500">No description available.</p>';
      // LinkedIn strips external links, so we fall back to the portal URL
      setApplyButton(null, jobUrl, site);
    } catch (err) {
      jdContent.innerHTML = \`<p class="text-red-500">\${err.message}</p>\`;
    }
  };
</script>

</body>
</html>`;
}

const jdCache = new Map<string, { html: string; expiresAt: number }>();

async function fetchJD(jobUrl: string, site: string): Promise<string> {
  const cached = jdCache.get(jobUrl);
  if (cached && Date.now() < cached.expiresAt) return cached.html;

  let html = '';

  if (site === 'linkedin') {
    // Extract numeric job ID from the LinkedIn URL
    const match = jobUrl.match(/(\d+)(?:\?|$)/);
    if (!match) return '';
    const jobId = match[1];
    const { HttpClient } = await import('./utils/http-client.js');
    const client = new HttpClient();
    const raw = await client.get(
      `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${jobId}`
    );
    // LinkedIn wraps description in a div with class containing "show-more-less-html__markup"
    const descMatch = raw.match(/class="[^"]*show-more-less-html__markup[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    html = descMatch ? descMatch[1].trim() : '';
  }

  jdCache.set(jobUrl, { html, expiresAt: Date.now() + CACHE_TTL_MS });
  return html;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);

  if (url.pathname === '/' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(getHtml());
    return;
  }

  if (url.pathname === '/generate' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(getGeneratePage());
    return;
  }

  if (url.pathname.startsWith('/resumes/') && req.method === 'GET') {
    const filename = basename(url.pathname.slice('/resumes/'.length));
    const filepath = join(__dirname, '..', 'resumes', filename);
    try {
      const pdf = readFileSync(filepath);
      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
      });
      res.end(pdf);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
    return;
  }

  if (url.pathname === '/api/jd' && req.method === 'GET') {
    const jobUrl = url.searchParams.get('jobUrl') || '';
    const site = url.searchParams.get('site') || '';
    try {
      const html = await fetchJD(jobUrl, site);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ html }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  if (url.pathname === '/api/jobs' && req.method === 'GET') {
    const rawTerms = url.searchParams.get('searchTerms') || 'software engineer,full stack';
    const searchTerms = rawTerms.split(',').map(t => t.trim()).filter(Boolean);
    const filter = url.searchParams.get('filter') || 'bangalore';
    const resultsWanted = Math.min(parseInt(url.searchParams.get('resultsWanted') || '20', 10), 50);

    try {
      const jobs = await fetchJobs(searchTerms, filter, resultsWanted);
      const statuses = getPipelineStatuses(jobs.map(j => String(j.id)));
      const jobsWithStatus = jobs.map(j => ({ ...j, pipelineStatus: statuses[String(j.id)] ?? null }));
      res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
      res.end(JSON.stringify(jobsWithStatus));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  if (url.pathname === '/api/pipeline' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getPipeline()));
    return;
  }

  if (url.pathname === '/api/pipeline' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const { jobId, status } = JSON.parse(body);
      if (!jobId || !status) throw new Error('jobId and status required');
      setStatus(String(jobId), status as PipelineStatus);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  if (url.pathname === '/api/notes' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const { jobId, notes } = JSON.parse(body);
      if (!jobId) throw new Error('jobId required');
      setNotes(String(jobId), notes ?? '');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  if (url.pathname === '/api/skills' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getSkillsFrequency()));
    return;
  }

  if (url.pathname === '/api/resume' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const { jd, jobId, type = 'resume' } = JSON.parse(body);
      if (!jd || typeof jd !== 'string') throw new Error('jd field is required');

      let filename: string | undefined;
      let coverLetterFilename: string | undefined;
      let tailoredJson: string;

      if (type === 'resume' || type === 'both') {
        const r = await generateResumePdf(jd);
        filename = r.filename;
        tailoredJson = r.tailoredJson;
      }
      if (type === 'cover-letter' || type === 'both') {
        const r = await generateCoverLetterPdf(jd);
        coverLetterFilename = r.filename;
        if (!filename) tailoredJson = r.tailoredJson;
      }

      const parsed = JSON.parse(tailoredJson!);
      saveResume(jobId ?? null, filename ?? coverLetterFilename ?? '', tailoredJson!, jd, type);
      if (jobId) setStatus(String(jobId), 'saved');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        filename,
        coverLetterFilename,
        targetRole: parsed.targetRole ?? '',
        targetCompany: parsed.targetCompany ?? '',
      }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  if (url.pathname === '/api/dashboard' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getDashboardStats()));
    return;
  }

  if (url.pathname === '/api/answer-question' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const { jd, question } = JSON.parse(body);
      if (!question) throw new Error('question is required');
      const answer = await answerQuestion(jd ?? '', question);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ answer }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  if (url.pathname === '/api/manual-job' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const { company, title, jobUrl, location, status, appliedAt } = JSON.parse(body);
      if (!company || !title) throw new Error('company and title required');
      addManualJob({ company, title, jobUrl, location, status: status || 'applied', appliedAt });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  // ── Career pages API ────────────────────────────────────────────────────────

  if (url.pathname === '/api/career-pages' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getCareerPages()));
    return;
  }

  if (url.pathname === '/api/career-pages' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const { company, url: pageUrl } = JSON.parse(body);
      if (!company || !pageUrl) throw new Error('company and url required');
      addCareerPage(String(company), String(pageUrl));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  if (url.pathname === '/api/career-pages' && req.method === 'DELETE') {
    const id = parseInt(url.searchParams.get('id') || '0', 10);
    if (id) deleteCareerPage(id);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (url.pathname === '/api/career-pages/scrape' && req.method === 'POST') {
    try {
      const body = await readBody(req);
      const { id } = JSON.parse(body);
      const pages = getCareerPages();
      const page = pages.find(p => p.id === Number(id));
      if (!page) throw new Error('Career page not found');
      const jobs = await scrapeCareerPage(page.url, page.company_name);
      const count = saveCareerJobs(jobs);
      markCareerPageScraped(page.id);
      console.log(`[career] scraped ${jobs.length} jobs from ${page.company_name} (${count} new)`);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ count: jobs.length }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: String(err) }));
    }
    return;
  }

  if (url.pathname === '/api/resume-history' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getResumeHistory()));
    return;
  }

  if (url.pathname === '/api/resume-insights' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getResumeInsights()));
    return;
  }

  if (url.pathname === '/api/career-jobs' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getCareerJobs()));
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(PORT, () => {
  console.log(`JobKit running at http://localhost:${PORT}`);
  console.log('Sources: LinkedIn guest API (Bengaluru + Remote India) + Remotive API (remote)');
});
