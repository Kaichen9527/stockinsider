# Research admission change

## ADDED Requirements

### Requirement: Preserve launch radar work and custody evidence

For the approved launch radar work, the project SHALL retain accessible Git and WIP with recorded commit identities and file hashes. The project SHALL keep the original draft PR head and protected lineage and record the scope of any inaccessible or unrecovered work.

#### Scenario: An earlier workspace is unavailable

- **WHEN** the previous workspace or its storage cannot be read
- **THEN** the custody record identifies the missing work, while the original workspace and storage are preserved for recovery

### Requirement: Verify the launch radar development environment

When Contabo staging capacity remains unverified, the project SHALL use the isolated Mac checkout and staging authorized by the November 26 handoff, with large artifacts on the verified external disk. Runtime acceptance SHALL use the sealed Linux candidate and its recorded source identity. The project SHALL verify the four approved skill files against upstream commit `5863806dd4e15c63174bee4e7515a4256792ecfa` and retain same-name installed skills.

#### Scenario: Cloud runtime model evidence is unavailable

- **WHEN** an operator has selected GPT-6.1 Sol with High reasoning and authenticated Cloud runtime evidence is unavailable
- **THEN** the environment record distinguishes the selected configuration from the unverified execution identity

### Requirement: Retain independent release gates for the launch radar amendment

The project SHALL follow the approved [launch radar amendment](../../launch-radar-amendment.md) for its named policy changes and retain the [original vNext requirements](../../spec.md) as the baseline for the earlier policy. The project SHALL retain the existing release HOLD pending the required independent review and CI gates.

#### Scenario: Local staging checks pass

- **WHEN** local staging and regression checks pass
- **THEN** the project records their tested source and scope and keeps the release HOLD in effect until its existing requirements are met
