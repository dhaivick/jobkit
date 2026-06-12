# JobKit

A personal job search command centre. Scrapes jobs from multiple boards, tracks your application pipeline, and uses Claude AI to generate tailored resumes and cover letters.

![TypeScript](https://img.shields.io/badge/TypeScript-5.5-blue) ![Node.js](https://img.shields.io/badge/Node.js-18%2B-green) ![License](https://img.shields.io/badge/license-MIT-brightgreen)

## Features

### Job Search
- **Multi-board scraping** — LinkedIn, Indeed, Glassdoor, Google, ZipRecruiter, Bayt, Naukri, BDJobs
- **Location filters** — Bengaluru, Remote, or Both in one search
- **Multi-keyword search** — comma-separate terms to search multiple roles simultaneously
- **30-minute result cache** — repeated searches are instant; no redundant scraping
- **ATS-aware apply button** — extracts the direct company application URL from job descriptions (Greenhouse, Lever, Workday, etc.) so you skip the aggregator and apply at the source

### AI Generation (powered by Claude)
- **Tailored resume** — Claude reads the JD and rewrites your resume bullets to match: surfaces the right experience, drops irrelevant skills, reorders for impact, renders as a clean 1-page PDF
- **Personalised cover letter** — Claude crafts a role-specific cover letter with concrete metrics and a company-aware opening hook
- **Generate both at once** — produce resume + cover letter in a single click
- **Application Q&A** — paste any form question ("Why do you want to work here?") and get a tailored answer grounded in your background and the JD

### Application Pipeline
- **7-stage tracking** — Saved → Applied → Screening → Interview → Offer → Rejected → Ghosted
- **Per-job notes** — store recruiter names, follow-up dates, or interview prep directly on each listing
- **Manual job entry** — track applications made outside JobKit (referrals, cold outreach, etc.)
- **One-click pipeline add** — after generating a resume, a pre-filled form lets you save the application immediately

### Dashboard & Analytics
- **Stats overview** — total tracked, active applications, response rate, avg days to first reply
- **Application funnel** — bar chart breakdown by status stage
- **Weekly activity chart** — applications filed per week over the last 8 weeks
- **Skills in demand** — frequency analysis across all scraped JDs so you know what to prioritise
- **Resume history** — log of every PDF generated with target role, company, and skills used
- **AI insights** — compares skills and companies across winning vs. losing applications to surface what's working

### Career Page Monitor
- **Direct scraping** — paste any company careers URL (Greenhouse, Lever, or a custom `/careers` page) and scrape openings directly
- **Saved page list** — re-scrape monitored companies with one click

### Storage
- **SQLite, local-first** — all jobs, pipeline state, notes, and generated documents stored in `jobkit.db` on your machine; nothing leaves your device except Claude API calls

---

## Getting Started

### 1. Prerequisites

- **Node.js >= 18** — [nodejs.org](https://nodejs.org)
- **pnpm** — `npm install -g pnpm`
- **Claude Code CLI** — required for AI features (resume, cover letter, Q&A)
  ```bash
  npm install -g @anthropic-ai/claude-code
  claude login
  ```

### 2. Clone and install

```bash
git clone https://github.com/lavohq/jobkit.git
cd jobkit
pnpm install
```

### 3. Set up your resume data

```bash
cp resume-data.sample.json resume-data.json
```

Open `resume-data.json` and fill in your details. This file is the single source of truth for all AI generation — the more detail you provide (metrics, specifics, awards), the better the output.

> `resume-data.json` is gitignored. Your personal data never gets committed.

### 4. Start the server

```bash
pnpm dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## Usage

### Searching for jobs

Type one or more comma-separated keywords in the search bar (e.g. `senior engineer, backend, node.js`) and choose a location filter — **Bengaluru**, **Remote**, or **Both**. Results are cached for 30 minutes.

### Generating a resume or cover letter

1. Click any job card to open the job description modal
2. Choose **Resume**, **Cover Letter**, or **Both** using the toggle
3. Click **Generate** — Claude tailors the output to the specific JD
4. The PDF opens automatically in a new tab and is saved to `resumes/`
5. Use the **Track this Application** form to save it to your pipeline in one step

Alternatively, go to the **Resume →** page to paste any job description directly.

### Answering application questions

Inside the job modal (or on the Resume page), expand **Application Q&A**, paste the question, and click **Get Answer**. The answer is grounded in your `resume-data.json` and the specific JD.

### Tracking the pipeline

Open the **Pipeline** tab to see all tracked applications. Click **+ Add Job** to manually add roles you applied to outside JobKit. Update status directly from the job description modal.

### Monitoring company career pages

Go to the **Companies** tab, enter a company name and career page URL, then click **Add Page**. Click **Scrape** to pull current openings directly.

---

## `resume-data.json` shape

```json
{
  "name": "Your Name",
  "email": "you@example.com",
  "phone": "+1 555 000 0000",
  "location": "City, Country",
  "linkedin": "https://linkedin.com/in/you",
  "github": "https://github.com/you",
  "website": "https://yoursite.com",
  "summary": "Optional. Leave empty — Claude will write one only if the role needs it.",
  "experience": [
    {
      "company": "Acme Corp",
      "title": "Senior Engineer",
      "location": "Remote",
      "from": "Jan 2022",
      "to": "Present",
      "bullets": ["Shipped X, resulting in Y% improvement in Z."]
    }
  ],
  "education": [
    { "institution": "University Name", "degree": "B.Sc. Computer Science", "year": "2019" }
  ],
  "skills": {
    "backend": ["Node.js", "TypeScript", "Python"],
    "cloud": ["AWS", "Docker", "Kubernetes"]
  },
  "awards": ["Engineer of the Quarter — Acme Corp, Q3 2023"],
  "projects": [
    { "name": "My Project", "description": "What it does.", "link": "https://github.com/you/project" }
  ]
}
```

See `resume-data.sample.json` for a complete example.

---

## Architecture

```
src/
├── server.ts          # HTTP server + full web UI (all tabs, modals, API routes)
├── resume.ts          # AI resume & cover letter generation (Claude CLI)
├── pdf.ts             # PDF rendering (PDFKit)
├── db.ts              # SQLite schema, queries, dashboard stats, insights
├── index.ts           # Scraper orchestration entry point
├── scrapers/          # Per-board scraper implementations
│   ├── linkedin.ts
│   ├── indeed.ts
│   ├── glassdoor.ts
│   ├── google.ts
│   ├── ziprecruiter.ts
│   ├── naukri.ts
│   ├── bayt.ts
│   ├── bdjobs.ts
│   ├── career-page.ts
│   └── index.ts
├── types/             # TypeScript interfaces
└── utils/             # HTTP client, proxy, HTML parser, text processing
```

---

## License

MIT
