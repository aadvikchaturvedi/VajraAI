'use strict';
// Append-only, hash-chained audit log (C7). seq + hash are computed by the DB trigger.
async function audit(db, actor, action, target, details = {}) {
  await db.query('INSERT INTO audit_log (actor, action, target, details) VALUES ($1, $2, $3, $4)',
    [String(actor), action, target == null ? null : String(target), JSON.stringify(details)]);
}

const VERIFY_SQL = `
WITH c AS (
  SELECT seq, prev_hash, hash,
         audit_hash(prev_hash, seq, ts, actor, action, target, details) AS recomputed,
         lag(hash) OVER (ORDER BY seq) AS prev_actual,
         lag(seq) OVER (ORDER BY seq) AS prev_seq
  FROM audit_log)
SELECT seq,
       CASE WHEN recomputed <> hash THEN 'HASH_MISMATCH'
            WHEN prev_seq IS NULL AND (seq <> 1 OR prev_hash <> repeat('0', 64)) THEN 'BAD_GENESIS'
            WHEN prev_seq IS NOT NULL AND seq <> prev_seq + 1 THEN 'SEQ_GAP'
            WHEN prev_seq IS NOT NULL AND prev_hash <> prev_actual THEN 'BROKEN_LINK' END AS problem
FROM c
WHERE recomputed <> hash
   OR (prev_seq IS NULL AND (seq <> 1 OR prev_hash <> repeat('0', 64)))
   OR (prev_seq IS NOT NULL AND (seq <> prev_seq + 1 OR prev_hash <> prev_actual))
ORDER BY seq LIMIT 1`;

async function verifyChain(db) {
  const [{ rows: bad }, { rows: stats }] = await Promise.all([
    db.query(VERIFY_SQL),
    db.query('SELECT count(*)::int AS n, max(seq)::bigint AS last_seq, (SELECT hash FROM audit_log ORDER BY seq DESC LIMIT 1) AS last_hash FROM audit_log'),
  ]);
  const s = stats[0];
  if (bad.length) return { ok: false, rows: s.n, first_broken_seq: Number(bad[0].seq), problem: bad[0].problem };
  return { ok: true, rows: s.n, last_seq: s.last_seq == null ? null : Number(s.last_seq), last_hash: s.last_hash };
}

module.exports = { audit, verifyChain };
