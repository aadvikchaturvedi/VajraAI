"""Regression: concurrent raw_score + pred_contrib on one booster aborted decision-service workers
("double free or corruption"), seen as dropped connections under load (ULB replay, 2026-12-18)."""
import subprocess
import sys
import textwrap


def test_concurrent_score_and_contributions_do_not_crash(syn_model_dir):
    code = textwrap.dedent(f"""
        import threading, numpy as np, lightgbm as lgb
        from vajra.model import ModelBundle
        b = ModelBundle.from_dir({str(syn_model_dir)!r})
        # the race needs a booster of realistic size; swap in one with 400 trees x 120 features
        rng = np.random.default_rng(0)
        Xt = rng.normal(size=(4000, 120)); yt = (Xt[:, 0] + rng.normal(size=4000) > 1.5).astype(int)
        big = lgb.train(dict(objective="binary", num_leaves=63, min_data_in_leaf=5, verbose=-1, num_threads=1),
                        lgb.Dataset(Xt, yt), num_boost_round=400)
        b._load(big.model_to_string())
        X = rng.normal(size=(32, 120))
        def work(k):
            for i in range(400):
                r = X[i % 32:i % 32 + 1]
                b.score(r) if (i + k) % 2 else b.contributions(r)
        ts = [threading.Thread(target=work, args=(k,)) for k in range(16)]
        [t.start() for t in ts]; [t.join() for t in ts]
        assert 1 <= b._created <= b._pool_max, b._created
        print("ok", b._created)
    """)
    p = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=300)
    assert p.returncode == 0 and "ok" in p.stdout, f"exit {p.returncode}: {p.stderr[-500:]}"
