---
author: Anant Agarwal
pubDatetime: 2026-12-20T02:15:00Z
title: "Designing Distributed Systems (2nd Ed.): Series Index"
featured: true
draft: false
tags:
  - distributed-systems
  - kubernetes
  - architecture
  - system-design
description: "Study notes and a pattern reference for Brendan Burns' Designing Distributed Systems, 2nd edition (O'Reilly, December 2024), organized by the book's five parts plus a decision-guide capstone."
---

This series is my personal study reference and public guide to **Designing Distributed Systems: Patterns and Paradigms for Scalable, Reliable Systems Using Kubernetes** (2nd edition, O'Reilly Media, December 2024) by **Brendan Burns**.

If you want the high-level takeaway and action plan first, check out the [book summary page](/books/designing-distributed-systems).

## How this series is organized

Instead of one post per chapter, the series mirrors the five parts of the 2nd edition plus a closing decision-guide:

1. **[Part I: Foundational Concepts (Chapters 1–2)](/posts/designing-distributed-systems/01-foundational-concepts)**: Why a shared pattern language matters, latency percentiles, reliability math, health checks, idempotency, delivery semantics, consistency, and Kubernetes orchestration.
2. **[Part II: Single-Node Patterns (Chapters 3–5)](/posts/designing-distributed-systems/02-single-node-patterns)**: Composing helper containers inside a single Pod: Sidecar, Ambassador, and Adapter.
3. **[Part III: Serving Patterns (Chapters 6–10)](/posts/designing-distributed-systems/03-serving-patterns)**: Scaling live traffic and coordination across nodes: Replicated Load-Balanced Services, Sharded Services, Scatter/Gather, FaaS, and Ownership Election.
4. **[Part IV: Batch Computational Patterns (Chapters 11–13)](/posts/designing-distributed-systems/04-batch-computational-patterns)**: Asynchronous and parallel processing: Work Queues, Event-Driven Pipelines & Pub/Sub, Resiliency, and Coordinated Batch (Join/Reduce).
5. **[Part V: Universal Concepts (Chapters 14–16)](/posts/designing-distributed-systems/05-universal-concepts)**: Cross-cutting production realities: Monitoring & Observability, AI Inference & Serving, and Common Failure Patterns.
6. **[Choosing the Right Pattern](/posts/designing-distributed-systems/06-choosing-the-right-pattern)**: A "My problem is..." decision table, one-line cheat sheet, and pattern composition playbook.
