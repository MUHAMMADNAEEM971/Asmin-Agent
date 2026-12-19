# PRD: Opsly (formerly Asmin) – Admin Task Management Web App

| | |
|---|---|
| **Version** | 0.1 (draft) |
| **Date** | 2026-12-19 |
| **Written from the view of** | Software company admin (product owner) + QA engineer |
| **Status** | For review |

---

## 1. Problem & Vision

Company admins (IT, HR, office, operations) run their work in chat, spreadsheets and email.
Because of that, tasks get lost, nobody owns them, there is no audit trail, and when an employee
leaves, their access to tools and data stays open.

**Vision:** one secure web app where admins create, assign, automate and audit every operational
task. Easy enough for non-technical staff, and strict enough to pass a SOC 2 or ISO 27001 review.

**Design pillars**
1. **Easy**: create a task in under 10 seconds, use it without training, keyboard-first, mobile-ready.
2. **Advanced**: workflows, automation, SLAs, templates, analytics and an API.
3. **Secure**: zero-trust by default, least privilege, a full audit trail, and encryption everywhere.

---

## 2. Users & Roles (RBAC)

| Role | What they can do |
|---|---|
| **Super Admin** | Tenant settings, SSO/SCIM, billing, security policies. Cannot delete audit logs. |
| **Security Admin** | MFA policy, IP allowlist, sessions, API tokens. Kept separate from billing. |
| **Billing Admin** | Plans, invoices and seats only. |
| **Workspace Admin** | Manages teams, projects, templates and automations within a workspace. |
| **Manager** | Assigns and approves tasks for their team, and sees team reports. |
| **Member** | Works on the tasks assigned to them or shared with them. |
| **Guest / Contractor** | Sees only the tasks shared with them. Access expires on a set date. |
| **Auditor (read-only)** | Reads audit logs and reports. Cannot change anything. |

Custom roles are built from granular permissions (`task.create`, `task.delete`, `automation.edit`, `audit.read`, …).
Permissions can be limited to the tenant, a workspace, a project or a single task.

---

## 3. Feature List

Priority: **P0** = MVP · **P1** = v1.x · **P2** = later

### 3.1 Task Management (core)
| # | Feature | Pri |
|---|---|---|
| T1 | Create, edit and delete tasks: title, description (rich text), assignee(s), due date, priority, status, labels | P0 |
| T2 | Subtasks and checklists | P0 |
| T3 | Views: List, Kanban board, Calendar | P0 |
| T4 | Comments with @mentions and file attachments (virus-scanned) | P0 |
| T5 | Quick-add bar with natural language ("Reset VPN for Ali tomorrow 3pm #IT !high") | P0 |
| T6 | Global search and saved filters | P0 |
| T7 | Recurring tasks (daily, weekly, cron-style) | P0 |
| T8 | Task dependencies (blocked by / blocks) | P1 |
| T9 | Timeline / Gantt view, and workload view per person | P1 |
| T10 | Custom fields (text, number, select, date, user, URL) | P1 |
| T11 | Time tracking and estimates | P1 |
| T12 | Bulk actions and CSV/Excel import and export | P1 |
| T13 | Soft delete with a 30-day trash and restore | P0 |
| T14 | Offline mode and installable PWA | P2 |

### 3.2 Admin Workflows & Templates
| # | Feature | Pri |
|---|---|---|
| W1 | **Employee onboarding template**: accounts, laptop, access, training checklist | P0 |
| W2 | **Employee offboarding template**: revoke access, collect assets, final pay; tied to SCIM | P0 |
| W3 | Request forms (public or internal) that create tasks: IT ticket, purchase request, leave request | P1 |
| W4 | Approval flows: single or multi-step, with an approval history | P1 |
| W5 | SLA policies with timers, escalation and breach alerts | P1 |
| W6 | Asset register (laptops, licenses) linked to tasks | P2 |
| W7 | Policy and compliance task packs (quarterly access review, backup check) | P2 |

### 3.3 Automation
| # | Feature | Pri |
|---|---|---|
| A1 | No-code rules: *When* (trigger) → *If* (condition) → *Then* (action) | P1 |
| A2 | Triggers: task created or updated, due date near, status change, form submitted, schedule, webhook | P1 |
| A3 | Actions: assign, change field, notify, create subtask, call webhook, send email | P1 |
| A4 | Automation run log, dry-run mode and loop protection | P1 |
| A5 | AI assistant: summarize threads, suggest assignee and priority, break a goal into tasks. Opt-in, and tenant data is not used for training | P2 |

### 3.4 Notifications & Collaboration
| # | Feature | Pri |
|---|---|---|
| N1 | In-app notification center, plus email digests | P0 |
| N2 | Per-user notification preferences and quiet hours | P0 |
| N3 | Slack, Microsoft Teams and WhatsApp Business notifications | P1 |
| N4 | Real-time updates and presence (who is viewing) | P1 |

### 3.5 Dashboards & Reports
| # | Feature | Pri |
|---|---|---|
| R1 | My Work dashboard: overdue, due today, assigned by me | P0 |
| R2 | Admin dashboard: open vs closed, overdue by team, SLA compliance, cycle time | P1 |
| R3 | Scheduled report emails (PDF/CSV) | P1 |
| R4 | Custom report builder | P2 |

### 3.6 Security & Compliance (non-negotiable)
| # | Feature | Pri |
|---|---|---|
| S1 | Email and password login with breached-password check (HIBP k-anonymity), argon2id hashing | P0 |
| S2 | **MFA**: TOTP and **passkeys/WebAuthn**. Admins can make it mandatory for all users, and it is always mandatory for admin roles | P0 |
| S3 | **SSO**: SAML 2.0 and OIDC (Google Workspace, Microsoft Entra ID, Okta) | P1 |
| S4 | **SCIM 2.0** provisioning and deprovisioning. Deactivating a user ends all their sessions at once | P1 |
| S5 | RBAC and custom roles, enforced on the server for every request and object (no IDOR) | P0 |
| S6 | **Immutable audit log**: logins (success and failure), permission changes, admin actions, data exports, SSO/SCIM changes. Each entry records IP, user agent and timestamp. Exportable, and streamable to a SIEM | P0 |
| S7 | Session management: idle timeout, absolute timeout, device list, remote sign-out | P0 |
| S8 | IP allowlist for the tenant and for API tokens | P1 |
| S9 | Encryption: TLS 1.3 in transit, AES-256 at rest, optional per-tenant keys (BYOK) | P0 / P2 |
| S10 | Rate limiting, CAPTCHA after repeated failures, and account lockout with alerts | P0 |
| S11 | Data retention policies, legal hold, GDPR export and delete | P1 |
| S12 | Scoped API tokens with expiry and last-used tracking | P1 |
| S13 | Secure file uploads: type and size allowlist, AV scan, signed URLs, no inline execution | P0 |
| S14 | Security headers: CSP, HSTS, X-Frame-Options, SameSite cookies; CSRF protection | P0 |
| S15 | Tenant data isolation (row-level security) with automated tests | P0 |

### 3.7 Platform & Integrations
| # | Feature | Pri |
|---|---|---|
| P1 | REST API (OpenAPI 3.1) and outgoing webhooks signed with HMAC | P1 |
| P2 | Google Calendar and Outlook calendar sync | P1 |
| P3 | Email-to-task (a unique inbox address per project) | P1 |
| P4 | Integrations with Jira, GitHub and Google Drive | P2 |
| P5 | Multi-language (English and Urdu, with RTL support), dark mode, WCAG 2.2 AA | P1 |

---

## 4. Non-Functional Requirements

| Area | Target |
|---|---|
| Performance | p95 API time < 300 ms; first page load < 2 s on 4G; board with 1,000 tasks renders in < 1 s |
| Availability | 99.9% monthly uptime; RPO ≤ 15 min, RTO ≤ 4 h |
| Scalability | 10k tenants, 500k users, 50M tasks |
| Security | OWASP ASVS Level 2, OWASP Top 10 covered, yearly third-party pentest |
| Compliance readiness | SOC 2 Type II, ISO 27001, GDPR |
| Accessibility | WCAG 2.2 AA |
| Browsers | Latest 2 versions of Chrome, Edge, Firefox and Safari; iOS and Android browsers |
| Observability | Structured logs, traces (OpenTelemetry), alerting, status page |

---

## 5. Suggested Tech Stack

- **Frontend:** Next.js (React) + TypeScript, Tailwind, TanStack Query; PWA
- **Backend:** Node.js (NestJS), or Python (FastAPI); REST + WebSockets
- **Database:** PostgreSQL with Row-Level Security; Redis for cache and queues
- **Jobs and automation:** BullMQ or Temporal, with distributed locks for recurring jobs
- **Search:** PostgreSQL full-text search, then Meilisearch or OpenSearch as data grows
- **Auth:** your own service built on vetted libraries, or a managed identity provider (Auth0, WorkOS, Keycloak)
- **Files:** S3-compatible storage + ClamAV scanning + signed URLs
- **Infrastructure:** Docker, Kubernetes or a managed container service; IaC with Terraform; secrets in a vault/KMS
- **CI/CD:** GitHub Actions with SAST (Semgrep or CodeQL), dependency scan, secret scan, container scan, DAST (OWASP ZAP)

---

## 6. QA Strategy (QA Engineer view)

### 6.1 Test pyramid
| Layer | Tooling | Target |
|---|---|---|
| Unit | Jest / Vitest / Pytest | ≥ 80% line coverage on business logic |
| API / contract | Supertest, Postman/Newman, Pact | Every endpoint, including tests for denied permissions |
| E2E | Playwright | Critical user journeys on Chromium, Firefox and WebKit |
| Visual | Playwright screenshots | Main screens, light and dark mode |
| Accessibility | axe-core in E2E tests | 0 serious or critical violations |
| Performance | k6 | Load, stress and soak tests against the NFR targets |
| Security | ZAP, Semgrep, Trivy, manual pentest | No high or critical findings open at release |

### 6.2 Critical test scenarios
1. **Authorization matrix:** every role × every action × every scope (allowed vs denied). Also try to access another tenant's task by ID; this must return 404 and write an audit entry.
2. **Authentication:** MFA enrollment and recovery, passkey login, lockout after N failures, session timeout, password reset tokens that work once and expire.
3. **SCIM offboarding:** deactivate a user in the IdP, then confirm all their sessions and API tokens are revoked within 60 s.
4. **Audit log integrity:** every admin action creates an entry, and no role can edit or delete an entry, including Super Admin.
5. **Automation safety:** loops are detected, dry-run changes nothing, and a recurring task is created exactly once even with several instances running.
6. **File upload:** EICAR test file is blocked; oversized, renamed and polyglot files are rejected; SVG/HTML cannot run script.
7. **Input security:** XSS payloads in title, comment and custom fields; SQL/NoSQL injection; CSRF on state-changing requests.
8. **Data:** CSV import with 10k rows, bad encodings and formula injection (`=cmd|…`) is sanitized on export.
9. **Concurrency:** two users edit the same task; conflicts are handled with no silent overwrite.
10. **Time zones and recurrence:** daylight-saving changes, end of month, leap year, users in different time zones.

### 6.3 Definition of Done (each feature)
- Acceptance criteria are met and demoed
- Unit, API and E2E tests are added and green in CI
- Permission tests cover both allowed and denied cases
- Audit events are emitted for sensitive actions
- Accessibility (axe) passes; works in dark mode and on mobile
- Security scans are clean; a threat model note is updated if the feature touches auth or data
- Docs and changelog are updated

### 6.4 Release quality gates
- 0 open P0/P1 bugs, 0 high or critical security findings
- Performance budget is met in the staging load test
- Rollback plan and feature flag are ready

---

## 7. Sample User Stories & Acceptance Criteria

**US-01: Quick add task**
*As a Member, I want to add a task in one line so I can capture work fast.*
- Given I press `Q`, when I type "Renew domain friday #IT !high" and press Enter,
  then a task is created with due date = next Friday, label = IT, priority = High.
- Total time from keypress to saved is under 1 s at p95.

**US-02: Offboard employee**
*As a Workspace Admin, I want to start an offboarding checklist so that no access is left open.*
- Given an employee is deactivated through SCIM, then an Offboarding task set is created automatically,
  with an assignee for each item, and the user's sessions are revoked.
- The audit log shows who started it, when, and each step's completion.

**US-03: Enforce MFA**
*As a Security Admin, I want to require MFA for all users.*
- Given the policy is on, users without MFA must enroll at their next login before they can reach any data.
- Admin roles cannot turn off their own MFA.
- The policy change is recorded in the audit log.

---

## 8. Success Metrics (KPIs)
- Time to create a task: median < 10 s
- Share of tasks completed on time: > 85%
- SLA compliance rate: > 95%
- Offboarding completed within 24 h: 100%
- Weekly active admins per tenant; 30-day retention
- Security: 0 cross-tenant incidents; average time to revoke access < 1 min

---

## 9. Release Roadmap
| Phase | Scope | Duration (estimate) |
|---|---|---|
| **MVP** | All P0: core tasks, 3 views, onboarding/offboarding templates, RBAC, MFA, audit log, notifications | 10–12 weeks |
| **v1.1** | SSO, SCIM, automation rules, approvals, SLA, admin dashboard, Slack/Teams | +8 weeks |
| **v1.2** | API and webhooks, custom fields, Gantt, forms, i18n (Urdu/RTL) | +6 weeks |
| **v2** | AI assistant, asset register, BYOK, custom reports, offline PWA | +10 weeks |

---

## 10. Risks & Open Questions
- **Complex automations become hard to understand.** Mitigation: run logs, dry-run mode, templates, limits on rule depth.
- **Building auth in-house is risky.** Mitigation: use a vetted identity provider or library, and pentest before GA.
- Open: single-tenant vs multi-tenant hosting option? Data residency needs (EU, Middle East, Pakistan)?
- Open: pricing per seat vs per workspace; which features go in a free tier?

---

## 11. Research Sources
- ClickUp, task management for administrators: https://clickup.com/features/task-management/administrators
- DronaHQ, admin panel features: https://dronahq.com/admin-panel-features
- Open-source enterprise task management (JWT + RBAC): https://github.com/KaloudasDev/task-management
- Gitnux, best task management software 2026: https://gitnux.org/best/task-management-online-software/
- Cloud Security Alliance, SaaS configuration checks: https://cloudsecurityalliance.org/articles/top-5-configurations-to-check-when-setting-up-a-new-saas-app
- UK NCSC, using SaaS securely: https://ncsc.gov.uk/collection/cloud/using-cloud-services-securely/using-saas-securely
- Enterprise-readiness checklist for B2B SaaS: https://startwithidentity.com/templates/enterprise-readiness-checklist-b2b-saas/
- Security Boulevard, B2B SaaS authentication checklist 2026: https://securityboulevard.com/2026/05/user-authentication-best-practices-for-b2b-saas-in-2026-a-security-engineers-checklist/
- OWASP ASVS (security verification standard): https://owasp.org/www-project-application-security-verification-standard/
