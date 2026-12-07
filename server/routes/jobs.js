const express = require('express');
const router = express.Router();
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { recommendationForScreeningRow } = require('../services/screeningRecommendation');

// All routes require auth
router.use(authMiddleware);

// GET /api/jobs
router.get('/', (req, res) => {
  const { market, status, search } = req.query;
  let query = 'SELECT j.*, u.name as created_by_name FROM jobs j LEFT JOIN users u ON j.created_by = u.id WHERE j.created_by = ?';
  const params = [req.user.id];

  if (market) { query += ' AND j.market = ?'; params.push(market); }
  if (status) { query += ' AND j.status = ?'; params.push(status); }
  if (search) { query += ' AND (j.title LIKE ? OR j.description LIKE ?)'; params.push(`%${search}%`, `%${search}%`); }

  query += ' ORDER BY j.created_at DESC';
  const jobs = db.prepare(query).all(...params);

  // Aggregate screening-based stats per job (matched by title, case/whitespace-insensitive):
  // Applications = candidates screened for this title, Strong Matches = 'Strong Hire'
  // recommendations, In Pipeline = candidates added to the pipeline for this title.
  const PIPELINE_STAGES = ['shortlisted', 'contacted', 'phone_screen', 'interview', 'offer'];
  const screenedCountStmt = db.prepare(
    `SELECT COUNT(*) as count FROM screenings WHERE created_by = ? AND lower(trim(job_title)) = lower(trim(?)) AND status = 'completed'`
  );
  const strongMatchCountStmt = db.prepare(
    `SELECT raw_json, recommendation, must_have_score, title_match_score, experience_score, resume_text, summary FROM screenings WHERE created_by = ? AND lower(trim(job_title)) = lower(trim(?)) AND status = 'completed'`
  );
  const inPipelineCountStmt = db.prepare(
    `SELECT COUNT(*) as count FROM candidates WHERE created_by = ? AND lower(trim(job_title)) = lower(trim(?)) AND pipeline_stage IN (${PIPELINE_STAGES.map(() => '?').join(',')})`
  );

  const withCounts = jobs.map(job => {
    const applicationCount = db.prepare('SELECT COUNT(*) as count FROM applications WHERE job_id = ?').get(job.id);
    const screened = screenedCountStmt.get(req.user.id, job.title);
    const strongMatches = strongMatchCountStmt.all(req.user.id, job.title).filter(row => recommendationForScreeningRow(row) === 'Strong Hire').length;
    const inPipeline = inPipelineCountStmt.get(req.user.id, job.title, ...PIPELINE_STAGES);
    return {
      ...job,
      application_count: applicationCount.count,
      screened_count: screened.count,
      strong_match_count: strongMatches,
      in_pipeline_count: inPipeline.count,
    };
  });

  res.json({ jobs: withCounts });
});

// GET /api/jobs/:id
router.get('/:id', (req, res) => {
  const job = db.prepare('SELECT j.*, u.name as created_by_name FROM jobs j LEFT JOIN users u ON j.created_by = u.id WHERE j.id = ?').get(req.params.id);
  if (!job || job.created_by !== req.user.id) return res.status(404).json({ error: 'Job not found.' });

  const applications = db.prepare(`
    SELECT a.*, c.name as candidate_name, c.email as candidate_email, c.current_title, c.ai_score
    FROM applications a
    LEFT JOIN candidates c ON a.candidate_id = c.id
    WHERE a.job_id = ?
    ORDER BY a.applied_at DESC
  `).all(req.params.id);

  res.json({ job, applications });
});

// POST /api/jobs
router.post('/', (req, res) => {
  const { title, description, requirements, location, market, employment_type, salary_min, salary_max, salary_currency, company } = req.body;

  if (!title || !location || !market) {
    return res.status(400).json({ error: 'Title, location and market are required.' });
  }

  const result = db.prepare(`
    INSERT INTO jobs (title, description, requirements, location, market, employment_type, salary_min, salary_max, salary_currency, company, created_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(title, description, requirements, location, market, employment_type || 'Full-time', salary_min, salary_max, salary_currency || 'GBP', company || null, req.user.id);

  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(result.lastInsertRowid);

  db.prepare('INSERT INTO activities (type, description, entity_type, entity_id, user_id) VALUES (?, ?, ?, ?, ?)').run(
    'job_created', `New job posted: ${title}`, 'job', job.id, req.user.id
  );

  res.status(201).json({ job });
});

// PUT /api/jobs/:id
router.put('/:id', (req, res) => {
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  if (!job || job.created_by !== req.user.id) return res.status(404).json({ error: 'Job not found.' });

  const { title, description, requirements, location, market, employment_type, salary_min, salary_max, salary_currency, status, company } = req.body;

  db.prepare(`
    UPDATE jobs SET title=?, description=?, requirements=?, location=?, market=?, employment_type=?, salary_min=?, salary_max=?, salary_currency=?, status=?, company=?, updated_at=CURRENT_TIMESTAMP
    WHERE id=?
  `).run(title || job.title, description ?? job.description, requirements ?? job.requirements, location || job.location, market || job.market, employment_type || job.employment_type, salary_min ?? job.salary_min, salary_max ?? job.salary_max, salary_currency || job.salary_currency, status || job.status, company !== undefined ? company : job.company, req.params.id);

  const updated = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  res.json({ job: updated });
});

// DELETE /api/jobs/:id
router.delete('/:id', (req, res) => {
  const job = db.prepare('SELECT * FROM jobs WHERE id = ?').get(req.params.id);
  if (!job || job.created_by !== req.user.id) return res.status(404).json({ error: 'Job not found.' });
  db.transaction(() => {
    const shared = db.prepare(`
      SELECT id FROM jobs WHERE created_by = ? AND id != ? AND lower(trim(title)) = lower(trim(?))
    `).get(req.user.id, job.id, job.title);
    const candidates = db.prepare(`
      SELECT c.id, c.job_title FROM candidates c
      WHERE c.created_by = ? AND (
        lower(trim(c.job_title)) = lower(trim(?)) OR
        EXISTS (SELECT 1 FROM applications a WHERE a.candidate_id = c.id AND a.job_id = ?) OR
        EXISTS (SELECT 1 FROM cv_matches m WHERE m.candidate_id = c.id AND m.job_id = ?) OR
        EXISTS (SELECT 1 FROM screenings s WHERE s.candidate_id = c.id AND s.created_by = ? AND lower(trim(s.job_title)) = lower(trim(?)))
      )
    `).all(req.user.id, job.title, job.id, job.id, req.user.id, job.title);
    const hasOtherLinks = db.prepare(`
      SELECT EXISTS (SELECT 1 FROM applications WHERE candidate_id = ? AND (job_id IS NULL OR job_id != ?))
          OR EXISTS (SELECT 1 FROM cv_matches WHERE candidate_id = ? AND (job_id IS NULL OR job_id != ?))
          OR EXISTS (SELECT 1 FROM screenings WHERE candidate_id = ? AND
            (created_by != ? OR job_title IS NULL OR trim(job_title) = '' OR lower(trim(job_title)) != lower(trim(?)))) AS linked
    `);
    db.prepare(`DELETE FROM activities WHERE user_id = ? AND entity_type = 'application'
      AND entity_id IN (SELECT id FROM applications WHERE job_id = ?)`).run(req.user.id, job.id);
    db.prepare("DELETE FROM activities WHERE user_id = ? AND entity_type = 'job' AND entity_id = ?").run(req.user.id, job.id);
    db.prepare('DELETE FROM applications WHERE job_id = ?').run(job.id);
    db.prepare('DELETE FROM cv_matches WHERE job_id = ?').run(job.id);
    if (!shared) {
      db.prepare('DELETE FROM screenings WHERE created_by = ? AND lower(trim(job_title)) = lower(trim(?))')
        .run(req.user.id, job.title);
    }
    for (const candidate of candidates) {
      const differentTitle = candidate.job_title && candidate.job_title.trim().toLowerCase() !== job.title.trim().toLowerCase();
      const otherLinks = hasOtherLinks.get(candidate.id, job.id, candidate.id, job.id, candidate.id, req.user.id, job.title).linked;
      if (!shared && !differentTitle && !otherLinks) {
        db.prepare("DELETE FROM activities WHERE user_id = ? AND entity_type = 'candidate' AND entity_id = ?").run(req.user.id, candidate.id);
        db.prepare('DELETE FROM candidates WHERE id = ? AND created_by = ?').run(candidate.id, req.user.id);
      } else if (!shared && !differentTitle && candidate.job_title) {
        db.prepare('UPDATE candidates SET job_title = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND created_by = ?')
          .run(candidate.id, req.user.id);
      }
    }
    db.prepare('DELETE FROM jobs WHERE id = ?').run(job.id);
  })();
  res.json({ message: 'Job deleted.' });
});

module.exports = router;
