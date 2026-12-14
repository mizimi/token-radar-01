# Token Radar — token-radar-01 entry (radar-3)

A radar for protocols that record no token yet: what a token would be worth if the protocol
issued one at its current record, how wide that claim's band is, and what farming it costs.

## Run it

```
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Node 22, standard library only. Writes `board.json`, `data.js`, `dashboard/`, `screenshots/`
and `dossier.json` into the output directory, deterministically — two runs, same bytes.

## The model (radar-3, in lib/model.ts)

v1 priced TVL at each category's median mcap/TVL multiple. Held out in 5 deterministic folds
over the snapshot's 128 tokenised peers, that model predicted real market caps at log-RMSE
1.0180 / log-MAE 0.7919 — worse than a plain size curve, because mcap/TVL falls as TVL grows.
radar-3 is the model the held-out evidence chose:

```
log10(implied) = a + b*log10(tvl_usd) + c*clamp(change_7d,-60,120)/100 + category_offset
(a, b, c)      Huber-robust ridge fit on the 128 tokenised peers
category_offset median log residual of the category's peers, shrunk n/(n+32)
held out       log-RMSE 0.9137 / log-MAE 0.6925  (radar-2: 1.0180 / 0.7919)
```

`validateModels` in lib/model.ts recomputes those numbers from the snapshot on every run;
the dashboard quotes the recomputation, not a pasted constant. Each row also carries an
uncertainty band (peer residual quartiles), a maturity-odds index (logistic peer prevalence
over the 428 rankable protocols, held-out AUC/Brier reported — never a launch prediction),
its three nearest tokenised comps, and a costed farm plan: capital by TVL band, gas by chain
class, weekly cadence, three budget tiers, an exit rule, and a total-cost line.

All 758 snapshot protocols are accounted for in the dashboard funnel: 416 record a token,
342 record none, 151 of those are wrapped/staked/bridged/CEX products set aside, and 192 are
ranked (40 watchlist + 152 early finds below the floor). Live-token protocols are set aside
with real market caps. The dashboard recomputes each row from the same coefficients, so the
page and board.json cannot drift apart.
