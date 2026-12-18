'use strict';
const { Router } = require('express');
const { z } = require('zod');
const { notFound } = require('../errors');

module.exports = function modelRoutes({ pool }) {
  const r = Router();
  const cols = 'id, version, variant, model_sha256, is_champion, trained_at, registered_at';
  r.get('/models', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT ${cols}, evaluation->'roc_auc' AS roc_auc, evaluation->'pr_auc' AS pr_auc FROM models ORDER BY id DESC LIMIT 100`);
    res.json({ items: rows });
  });
  const loadOne = async (idRaw, extra) => {
    const id = idRaw === 'champion' ? null : z.coerce.number().int().positive().parse(idRaw);
    const q = id == null ? `SELECT ${cols}, ${extra} FROM models WHERE is_champion` : `SELECT ${cols}, ${extra} FROM models WHERE id = $1`;
    const { rows } = await pool.query(q, id == null ? [] : [id]);
    if (!rows.length) throw notFound('model not found');
    return rows[0];
  };
  // metadata without the model binary; feature vocabularies trimmed to names/kinds
  r.get('/models/:id', async (req, res) => {
    const m = await loadOne(req.params.id, 'metadata');
    const meta = { ...m.metadata, features: (m.metadata.features || []).map((f) => ({ name: f.name, kind: f.kind })) };
    res.json({ ...m, metadata: meta });
  });
  r.get('/models/:id/evaluation', async (req, res) => {
    const m = await loadOne(req.params.id, 'evaluation');
    res.json({ model_id: Number(m.id), version: m.version, variant: m.variant, is_champion: m.is_champion, evaluation: m.evaluation });
  });
  return r;
};
