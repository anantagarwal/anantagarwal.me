---
author: Anant Agarwal
pubDatetime: 2026-12-20T02:19:00Z
title: "04. Batch Computational Patterns (Designing Distributed Systems, Part IV)"
featured: false
draft: false
tags:
  - distributed-systems
  - kubernetes
  - work-queue
  - batch-processing
description: "Part IV of Designing Distributed Systems (Chapters 11–13): work queue systems, event-driven pub/sub pipelines, queue resiliency, and coordinated Join/Reduce batch jobs."
---

**Previous:** [03. Serving Patterns](/posts/designing-distributed-systems/03-serving-patterns) | **Series:** [Series Index](/posts/designing-distributed-systems/series-index) | **Next:** [05. Universal Concepts](/posts/designing-distributed-systems/05-universal-concepts)

## TL;DR

**Part IV moves from synchronous request/response to asynchronous and parallel background computation:** **work queues** decouple producers from dynamically scaled, idempotent workers; **event-driven pipelines** compose reusable _copier, filter, splitter, sharder, and merger_ stages over pub/sub with work stealing, priority lanes, and DLQs; and **coordinated batch** uses **Join** barriers and **Reduce** stages when parallel tasks must all finish before summarizing.

## 1. Work queue systems (Chapter 11)

Suppose customers upload passports for **KYC identity verification** or request **PDF monthly bank statements**, each taking 10 to 30 seconds of OCR, PDF rendering, and compliance checks. Running that inline on the mobile API server causes HTTP timeouts and crashes under end-of-month bursts.

A generic **work queue system** decouples the flow into three clean interfaces:

1. **Source (producer):** Accepts the KYC upload, stores the encrypted document in object storage, and pushes a lightweight job descriptor onto the queue.
2. **Work queue:** Persists pending jobs and tracks in-flight **visibility timeouts (leases)**. When Worker A pulls a job, it becomes hidden for `60s`. If Worker A crashes before acknowledging completion, the lease expires and the job becomes visible again for Worker B.
3. **Worker (consumer):** Pulls one job, executes it **idempotently** (because a worker can finish the check and crash _before_ sending the ack, causing at-least-once re-execution), and acknowledges completion.

### Dynamic scaling and the multiworker pattern

- **Scale on queue depth, not CPU:** CPU lags behind sudden end-of-month statement bursts and stays flat while jobs sit queued. Scale workers proportionally to `pending_jobs / target_per_worker`.
- **Multiworker Pod pattern:** Separate the queue-polling boilerplate from the domain logic inside the same Pod: a generic queue-adapter container pulls jobs and invokes the domain worker container (e.g., an OCR or PDF renderer) over `localhost` or a shared volume.

---

## 2. Event-driven batch processing (Chapter 12)

A single queue handles one isolated task well, but real banking workflows (like a **new bank account onboarding flow**: KYC verification, virtual card issuance, AML/sanctions screening, welcome email, and CRM sync) need many independent reactions.

### Pipelines over pub/sub: the five primitives

Instead of having the signup service call five downstream teams synchronously, publish `account.created` to a **pub/sub** broker (like Kafka) and compose five reusable stream-processing stages:

| Primitive    | What it does                                   | Banking / fintech example                                                       |
| ------------ | ---------------------------------------------- | ------------------------------------------------------------------------------- |
| **Copier**   | Duplicates a stream to multiple topics/sinks   | Send live payment events to both settlement and an immutable compliance archive |
| **Filter**   | Drops events failing a predicate               | Pass only `kyc_status == 'approved'` accounts to card issuance                  |
| **Splitter** | Breaks one composite event into smaller events | Split a corporate payroll batch file into one event per employee payout         |
| **Sharder**  | Partitions a stream across `N` queues by key   | Route by `account_id` so each account's ledger events stay ordered              |
| **Merger**   | Combines multiple upstream topics into one     | Merge `tx-card`, `tx-ach`, and `tx-wire` into a unified fraud-scoring stream    |

### Resiliency and performance in production

Naive queues stall under three real-world stresses:

- **Imbalanced queues -> Work stealing:** If per-partner-bank queues leave one worker idle while a major partner has 10,000 pending payouts, idle workers should check sibling queues and "steal" pending items so cluster capacity never sits idle.
- **Head-of-line blocking -> Priority queues:** Separate `high` and `low` lanes so a nightly bulk statement export does not delay real-time **fraud-alert notifications** or **OTP codes** by an hour. Use weighted polling (e.g., 80% `high`, 20% `low`) so low-priority jobs do not starve completely.
- **Retry storms & poison pills -> Backoff + DLQ:** Retry transient errors (`503` from a card network) with **jittered exponential backoff** (`base * 2^attempt + random_jitter`). Route permanent errors (`400 Bad Request` / malformed IBAN) and messages exceeding `max_attempts` straight to a monitored **Dead-Letter Queue (DLQ)** so one bad payload does not loop forever.

---

## 3. Coordinated batch processing (Chapter 13)

Independent workers have no built-in way to answer _"are all 20 parallel settlement shards finished yet?"_ Suppose 20 workers process 10 million daily card authorizations across regional partitions, and a final **end-of-day merchant reconciliation** step needs a global sum of fees and net payouts per merchant.

Coordinated batch processing adds two MapReduce-style synchronization primitives:

1. **Join (barrier synchronization):** Track completion of all `N` indexed sub-tasks (`0..N-1`) for a `SETTLEMENT_DATE` and block the next stage until every task succeeds. Each worker writes its partial output to a shard-specific path (`part-{index}.json`) so workers never contend on writes.
2. **Reduce:** Once the barrier opens, a reducer reads `part-0..part-(N-1)` and aggregates them into a final `count`, `sum`, or `histogram` (net settlement per merchant).

**Watch out for stragglers:** Just like scatter/gather, a Join barrier is only as fast as the slowest worker. Set per-task timeouts and clear retry policies for a single failed shard index so one stuck Pod does not hold back end-of-day reconciliation.

## How it works

Events flow from core banking producers into queues or pub/sub stages, with DLQs isolating poison pills and Join/Reduce barriers synchronizing parallel reconciliation stages:

```mermaid
flowchart LR
  Prod["Core Banking API"] --> Q[("Work Queue / PubSub")]
  Q --> W0["Reconcile Worker 0"]
  Q --> W1["Reconcile Worker 1"]
  W0 --> Join["Join Barrier<br/>(All N Shards Done)"]
  W1 --> Join
  Join --> Reduce["Reduce<br/>(Merchant Net Payouts)"]
  W0 -.->|Max Retries / Bad IBAN| DLQ[("DLQ")]
  classDef control stroke-width:2px;
  classDef data stroke-width:2px;
  classDef bad stroke-width:2px;
  class Join,Reduce control;
  class Q data;
  class DLQ bad;
```

_Work queues and pub/sub stages process jobs asynchronously, with DLQs for poison pills and Join/Reduce barriers when stages must synchronize._

## Kubernetes example: statement queue autoscaling + Indexed Job

Pair a KEDA `ScaledObject` to autoscale statement/KYC workers from queue depth (`0` to `20`) with a Kubernetes **Indexed Job** (`completionMode: Indexed`) for coordinated end-of-day settlement reconciliation:

```yaml
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata:
  name: statement-worker-scaler
spec:
  scaleTargetRef:
    name: statement-worker
  minReplicaCount: 0
  maxReplicaCount: 20
  triggers:
    - type: redis
      metadata:
        address: work-queue:6379
        listName: statement-jobs
        listLength: "5"
---
apiVersion: batch/v1
kind: Job
metadata:
  name: eod-settlement-map
spec:
  completions: 10
  parallelism: 5
  completionMode: Indexed
  template:
    spec:
      restartPolicy: OnFailure
      containers:
        - name: reconciler
          image: my-bank/settlement-reconciler:1.0.0
          env:
            - name: SETTLEMENT_DATE
              value: "2026-12-20"
            - name: TOTAL_SHARDS
              value: "10"
```

Once all 10 indices succeed, a downstream reducer Pod merges `part-0` through `part-9` safely without write contention.

## Modern context

**KEDA** is the standard Kubernetes autoscaler for queue-depth and pub/sub lag scaling. For multi-stage pipelines and Join/Reduce DAGs, teams typically use **Argo Workflows**, **Temporal**, or **Kafka (KRaft)** / **NATS JetStream** rather than wiring raw `Job`s manually.

## Remember this

> - **Work queues:** Scale on **queue depth** (not CPU), use **visibility leases**, and make every worker **idempotent**.
> - **Event-driven pipelines:** Compose _copier, filter, splitter, sharder, merger_ over pub/sub; enforce **event schemas** early.
> - **Resiliency:** Prevent starvation with **work stealing** and **priority lanes** (fraud alerts before bulk statements); isolate poison pills with **jittered backoff + DLQs**.
> - **Coordinated batch:** **Join** waits for all `N` indexed workers (`part-{index}`), then **Reduce** merges the final settlement summary.

## Related posts

- [03. Serving Patterns](/posts/designing-distributed-systems/03-serving-patterns)
- [05. Universal Concepts](/posts/designing-distributed-systems/05-universal-concepts) (observability and failure patterns that apply to every pipeline)
