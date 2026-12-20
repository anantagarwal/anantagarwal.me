---
author: Anant Agarwal
pubDatetime: 2026-12-20T02:20:00Z
title: "05. Universal Concepts (Designing Distributed Systems, Part V)"
featured: false
draft: false
tags:
  - distributed-systems
  - observability
  - ai
  - failure-modes
description: "Part V of Designing Distributed Systems (Chapters 14–16): monitoring and observability, AI inference and serving (new in 2nd ed.), and common failure patterns."
---

**Previous:** [04. Batch Computational Patterns](/posts/designing-distributed-systems/04-batch-computational-patterns) | **Series:** [Series Index](/posts/designing-distributed-systems/series-index) | **Next:** [06. Capstone: Choosing the Right Pattern](/posts/designing-distributed-systems/06-choosing-the-right-pattern)

## TL;DR

**Part V covers the cross-cutting realities that apply to every distributed architecture:** **observability** (how metrics, traces, and logs answer different questions in production), **AI inference and serving** (new in the 2nd edition, applying replication, sharding, and caching to GPU models and RAG), and **nine common failure patterns** that break production systems even when hardware is healthy.

---

## Chapter 14: Monitoring and observability

**Monitoring** tracks _known_ failure modes against predefined thresholds (e.g., card-authorization `5xx > 0.5%`). **Observability** ensures your system emits rich enough telemetry to debug _unknown_ failure modes without shipping new code. Across 40 Pods and 3 payment queues, you need all three signals working together:

| Signal      | Question it answers                                    | Key practice                                                           | Common pitfall                                                                                        |
| ----------- | ------------------------------------------------------ | ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Metrics** | _What_ is broken and _when_ did it start?              | Track **RED** (Rate, Errors, Duration `p50/p95/p99` histograms)        | Adding unbounded high-cardinality labels (`account_id`, `transaction_id`), which OOMs Prometheus      |
| **Traces**  | _Where_ across services did latency or failure happen? | Propagate W3C `traceparent` across HTTP, ambassadors, and Kafka/queues | Dropping trace context at async queue boundaries, splitting one payment flow into disconnected traces |
| **Logs**    | _Why_ did this specific operation fail?                | Emit structured JSON (`level`, `msg`, `trace_id`, `error`)             | Logging unstructured text, unmasked card PANs/PII, or noisy `DEBUG` lines on hot paths                |

**Aggregation and alerting:** Collect telemetry into central stores (Prometheus/Mimir, Loki/Elasticsearch, Tempo/Jaeger), using [adapter containers](/posts/designing-distributed-systems/02-single-node-patterns) for legacy core-banking binaries that do not speak your standard format. Page humans on **user-facing symptoms** (SLO burn rate, `5xx` spikes, `p99` breaches), not noisy infrastructure thresholds like `"Pod CPU > 80%"`.

---

## Chapter 15: AI inference and serving

Serving AI models in banking (such as real-time **fraud-detection copilots** or **AML/compliance policy assistants**) is not a separate universe. It is **replicated, sharded, and cached distributed serving** under GPU memory and second-scale latency constraints:

1. **Hosting a model:** Loading a 14 GB+ model from object storage into GPU VRAM takes tens of seconds, so Pods need generous `startupProbe` / `readinessProbe` windows. Because single-request GPU utilization is poor, production runtimes use **continuous batching** to pack concurrent prompts into shared matrix operations, and scale on **GPU queue depth / KV-cache pressure** rather than CPU.
2. **Distributing a model:** When weights exceed a single GPU's VRAM (e.g., a 70B-parameter compliance model on 80 GB GPUs), apply [sharding](/posts/designing-distributed-systems/03-serving-patterns) (splitting layers or tensor slices across multiple GPUs/nodes) combined with [replicated serving](/posts/designing-distributed-systems/03-serving-patterns) for throughput. Unlike stateless HTTP APIs, **prefix/KV-cache locality** matters: routing multi-turn analyst investigations back to the same replica avoids recomputing the shared prompt prefix.
3. **Retrieval-Augmented Generation (RAG):** Grounding an AML compliance assistant by querying a vector or keyword index of regulatory rules and KYC case notes before inference is a [scatter/gather](/posts/designing-distributed-systems/03-serving-patterns) step. Budget for the extra retrieval hop, tail latency across index shards, and document-ingestion staleness.
4. **Testing and deployment:** Because model outputs are probabilistic, version prompts alongside model weights, run automated **evals** in CI, and roll out model or prompt changes via [ambassador](/posts/designing-distributed-systems/02-single-node-patterns) / gateway **canary traffic splits**.

---

## Chapter 16: Common failure patterns

Hardware crashes are easy to reason about; the hardest outages happen when healthy-looking traffic or subtle design habits cascade.

### Traffic and load failures

- **The thundering herd:** Thousands of mobile banking apps or Pods expire an FX-rate cache key, reconnect, or retry at the exact same second (e.g., market open or payday morning with fixed `5s` retry timers), creating a 10x spike that keeps a recovering payment gateway down. **Fix:** Add **random jitter** (`delay + random(0, jitter)`) to all retries, cache TTLs, and cron jobs, plus singleflight request coalescing for cache misses.
- **The absence of errors is an error:** Your `5xx` dashboard shows `0%`, yet customers say card payments are failing, because a broken DNS record, expired TLS cert, or bad Ingress rule stopped traffic from reaching your Pods at all. **Fix:** Alert on **sudden drops in request rate** and run external synthetic probes.
- **Client and expected errors:** Treating `400`/`401`/`404`/`429` (insufficient funds, expired card, rate-limited scraper) the same as `500`/`503` pages on-call engineers for expected customer behavior. **Fix:** Separate `4xx` from `5xx` in SLOs and validate inputs cleanly at the boundary so bad client payloads return `4xx`, not unhandled `500`s.
- **Processing obsolete work:** During a spike, queue wait times climb past 30 seconds and workers burn CPU authorizing card swipes whose point-of-sale terminal already timed out (and retried). **Fix:** Propagate **request deadlines** (`X-Request-Deadline`) and drop expired jobs immediately at dequeue time.

### Design and operational failures

- **Versioning errors:** Rolling deploys mix `v1` and `v2` Pods simultaneously against the same ledger database and Kafka topics. **Fix:** Use **expand-and-contract** migrations (new fields optional first, deploy readers before writers, delete old fields only after `v1` is gone).
- **The myth of optional components:** An "optional" rewards-points calculator or marketing webhook hangs without a timeout, exhausting the main payment API's thread pool and freezing checkout. **Fix:** Give every optional dependency a **short timeout**, **circuit breaker**, and **tested fallback** (or move it off the critical path onto a queue).
- **Accidental over-cleanup:** A buggy garbage-collection job (e.g., an empty prefix on an archive delete, or treating a transient `503` as "account closed") wipes live compliance or customer records. **Fix:** Enforce **dry-run modes**, **blast-radius caps** (abort if deleting `>5%` of records), and **soft-delete grace periods**.
- **Challenges with the breadth of inputs:** Production traffic sends 100 MB bulk-payment CSVs, 50,000-item JSON arrays, or Unicode edge cases in remittance memos that OOM Pods passing every unit test. **Fix:** Enforce strict payload size and pagination limits at the API edge and fuzz-test parsers.
- **The second-system problem:** Rewriting a "messy v1" core ledger from scratch bloats with speculative abstractions for 18 months while missing v1's hard-won edge-case fixes. **Fix:** Evolve incrementally (extracting [sidecars](/posts/designing-distributed-systems/02-single-node-patterns) or strangler-fig routes) and refuse to add patterns without a current bottleneck.

## How it shows up in Kubernetes

An AI compliance assistant illustrates how caching, scatter/gather RAG, GPU replicas, and end-to-end telemetry fit together, with timeouts and deadlines enforced at every hop:

```mermaid
flowchart LR
  User["Analyst / App"] --> GW["Gateway + Semantic Cache<br/>(Rate Limit + Deadline)"]
  GW -->|Cache Miss| RAG["RAG Orchestrator"]
  RAG -->|Scatter/Gather| Vec[("AML / Policy Index")]
  RAG -->|Prompt + Context| GPU["GPU Model Replicas"]
  GPU -.->|OTLP + /metrics| Obs["OTel / Prometheus"]
  classDef control stroke-width:2px;
  classDef data stroke-width:2px;
  class GW,RAG control;
  class Vec,Obs data;
```

_AI inference layers caching, scatter/gather RAG, and GPU replicas, monitored end-to-end with unified telemetry and bounded by deadlines._

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: compliance-llm-inference
spec:
  replicas: 2
  selector:
    matchLabels:
      app: compliance-llm
  template:
    metadata:
      labels:
        app: compliance-llm
    spec:
      containers:
        - name: model-server
          image: my-bank/vllm-server:1.0.0
          resources:
            limits:
              nvidia.com/gpu: "1"
          startupProbe:
            httpGet:
              path: /health
              port: 8000
            failureThreshold: 18
            periodSeconds: 10
          readinessProbe:
            httpGet:
              path: /health/readiness
              port: 8000
            periodSeconds: 10
```

## Remember this

> - **Metrics** = what/when, **Traces** = where, **Logs** = why (always propagate `traceparent` across queues too, and mask PII/PANs).
> - **AI serving** = replicated/sharded GPU serving + caching + scatter/gather RAG + evals/canaries.
> - **Zero errors can mean zero traffic:** alert on request-rate drops alongside `5xx` spikes.
> - Prevent cascading outages with **jittered retries**, **propagated deadlines**, **N/N-1 schema compatibility**, **blast-radius caps on cleanup**, and **timeouts on "optional" dependencies**.

## Related posts

- [04. Batch Computational Patterns](/posts/designing-distributed-systems/04-batch-computational-patterns)
- [06. Capstone: Choosing the Right Pattern](/posts/designing-distributed-systems/06-choosing-the-right-pattern) (decision table and full-series cheat sheet)
