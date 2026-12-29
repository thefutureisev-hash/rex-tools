# MCS compliance: what we must keep, and how the app tracks it

The **MCS compliance** tab keeps one job file per solar PV / battery installation and the
business-level records an MCS assessor checks. This note explains what MCS (and the other
bodies a job touches) require, and where each requirement lives in the app.

Researched December 2026. **MCS changed its scheme in 2026, and some figures still differ between
sources.** Those are marked ⚠ below. Check them against the current issue of each document on
mcscertified.com, or with our certification body.

## 1. The scheme in 2026

- **Two schemes are running side by side.** The current scheme is MCS 001-1 (the Contractor Standard)
  with consumer code (RECC) membership. The **redeveloped scheme** replaces MCS 001-1 with the
  **Installer Operating Requirements** (MCS:2025, Issue 2.0, 8 Sept 2026), the **MCS Customer
  Commitment** and the **Conformity Assessment Guidelines**. NICEIC started moving installers across
  in March 2026 and NAPIT in April 2026. Every installer is reported to need to be on the redeveloped
  scheme by **31 March 2027** ⚠.
- **Technical standards:** MIS 3002 (Solar PV, Issue 6.0 / "MIS 3002:2025", March 2026) and
  MIS 3012 (Battery storage, MIS 3012:2025). Under the redeveloped scheme, the contract and pre-sale
  parts moved into **MCS 032**, the pre-sale information and performance estimate standard for
  PV and batteries. That information must be given at first contact and before any contract.
- **What's new in the redeveloped scheme:**
  - A direct **Installer Agreement** with MCS.
  - An **annual declaration**.
  - An **MCS-approved financial protection product for every domestic customer**, replacing the
    insurance-backed guarantee approach.
  - Named roles: a **Licensee**, a **Main Contact** and a **Technical Supervisor** per technology.
  - Recorded **supervision** of employees and subcontractors (clause 5.7).
  - An **operating scenario** (A–D, Appendix A), which decides which processes we must show.
  - Consumer code membership is reported to become optional once we have transferred ⚠.
- **Risk-based assessment:**
  - *Reduced*: every three years.
  - *Standard*: yearly, at least one site per technology.
  - *Enhanced*: yearly, at least five sites per technology.

  The assessor reviews our processes and controls, then inspects installed jobs against MCS 032
  and MIS 300x. The Main Contact and the relevant technical supervisor must be there on the day.
  For every non-conformity we must give the **root cause plus corrective and preventive action, with
  evidence**.

## 2. Per job: what the app's checklist covers

Each job gets the checklist items that apply to it: PV, battery or both; domestic or business;
G98 or G99. Items that need proof cannot be ticked until **a file is attached** or **a note is
written**. N/A needs a reason. Every change is logged with who made it and when.

| Stage | Main requirements | Source |
|---|---|---|
| 1. Pre-sale | Enquiry logged; MCS pre-sale information at first contact; RECC info or MCS Customer Commitment | MCS 032; RECC; Customer Commitment |
| 2. Survey | Site survey (remote surveys: tell the customer in writing); MCS shade assessment (sun-path, objects within 10 m); roof structure and wind/snow loads (MCS 012 roof kits); existing electrics; battery location (no escape routes, lofts or bedrooms; ventilation, flood, temperature); planning | MIS 3002; MIS 3012; IET CoP for EESS; PAS 63100 |
| 3. Design | PV design (string limits at temperature extremes, cables, protection); battery design; MCS-certified products; **MCS performance estimate with the required wording**; self-consumption/savings shown as estimates; G99 application when needed | MIS 3002; MIS 3012; MCS 032; EREC G99 |
| 4. Contract | Written quote; signed contract; 14-day cancellation rights; deposit ≤ 25% (and ≤ 60% with advance payments) and protected; financial protection / IBG bought | Consumer Contracts Regs 2013; RECC; Financial Protection Standard |
| 5. Before install | **G99 approval before installation**; written early-start request if starting inside 14 days; RAMS; named and qualified team and supervisor | EREC G99; CCRs; Installer Operating Requirements 5.7 |
| 6. Installation | Photos of hidden work (fixings, flashings, cable routes); serial numbers; supervision check; labels; fire detection where the battery is in a rarely used space (BS 5839-6) | MIS 3002; MIS 3012; PAS 63100 |
| 7. Commissioning | BS EN IEC 62446-1 PV tests; BS 7671 EIC (battery: Zs and PFC in every operating mode); MIS 3012 battery commissioning checklist; grid protection settings; calibrated instruments; signed commissioning record | MIS 3002; MIS 3012; BS 7671 |
| 8. Handover | Handover pack (design, estimate, tests, manuals, warranties, maintenance, shutdown procedure, DNO copy); signed handover declaration; warranties registered | MIS 3002 6.2–6.3; MIS 3012 |
| 9. Notifications | MCS Installation Database registration and certificate; DNO G98 notification **within 28 days**, or the G99 commissioning document; Building Regulations through our competent person scheme; guarantee / financial protection certificate | Installer Operating Requirements; EREC G98/G99; Building Regs 2010 |
| 10. Close | Feedback asked for (complaints logged); file reviewed by the technical supervisor | Installer Operating Requirements |

**Deadlines.** Entering the commissioning date starts these clocks, in calendar days. Admins can
change them under Company records → Time limits:

| Deadline | Default | Note |
|---|---|---|
| MCS registration | 10 days | ⚠ The long-standing rule. Some sources say the redeveloped scheme allows 30 days; keep 10 until our certification body confirms |
| G98 notification | 28 days | |
| G99 commissioning document | 28 days | Check what our DNO (UKPN) asks for |
| Building Regulations notification | 30 days | ⚠ Check with our competent person scheme |
| Cancellation period | 14 days | From the contract date |

**Red flags** (these block closing the job file):

- installation started on a G99 job before approval;
- work started inside the cancellation period without a written request;
- work started with no signed contract on file;
- a deadline that has passed;
- a battery planned for a loft.

## 3. Business records (Company records page)

- **Certification, roles and insurance:**
  - MCS number and certification body;
  - scheme and operating scenario;
  - assessment frequency and next date;
  - Installer Agreement and annual declaration;
  - Licensee, Main Contact and technical supervisors (PV and battery);
  - consumer code and financial protection provider;
  - competent person scheme;
  - public and employer's liability insurance.
- **Training and competence register:** start date, employee or subcontractor, qualifications
  (battery work needs an approved battery qualification) and expiry. Attach the certificates.
- **Test instrument calibration:** at least yearly; instruments labelled; certificates attached.
- **Complaints log:** every complaint, justified or not. Record:
  - the date received;
  - what it was;
  - the root cause;
  - the action taken;
  - the preventive action.

  After 8 weeks unresolved, the customer can go to dispute resolution. RECC's own process moved to
  Green Homes Dispute Resolution in January 2026.
- **Non-conformities and corrective actions:** root cause, correction, prevention and deadline.
- **Procedures (document control):** the app starts with the 13 procedures an assessor expects. It
  flags any without a version (that is, not yet written) and reviews that fall due.
- **Subcontractors:** agreement, insurance and competence. We stay responsible for their work.

The **Assessment readiness** page brings all of this together, along with every job's issues
and coming deadlines.

## 4. Points to confirm (⚠)

The MCS, RECC and NAPIT documents could not be opened directly while this was written. The figures
above come from search results that quote them, and from installer guides. Before relying on them,
check:

1. The MCS registration deadline under the redeveloped scheme (10 or 30 days).
2. Our transfer date to the redeveloped scheme, and whether we will keep RECC membership after it.
3. The exact performance estimate wording and handover declaration in MIS 3002 Issue 6.0 / MCS 032.
4. The current RECC deposit rules (Consumer Code v9, July 2026).
5. Our competent person scheme's notification deadline.
6. UKPN's G98/G99 submission requirements.

Start with our certification body's assessment checklist (NAPIT publishes one, "MCS Redeveloped
Scheme Assessment Guidance Document and Checklist").

## Sources

- [MCS Installer Operating Requirements, MCS:2025 Issue 2.0 (Sept 2026)](https://mcscertified.com/wp-content/uploads/2026/09/MCS-Installer-Operating-Requirements_MCS2.0_2026.pdf)
- [MIS 3002 Solar PV Standard v6.0 (Mar 2026)](https://mcscertified.com/wp-content/uploads/2026/03/MIS-3002_Solar-PV-Systems-V6.0-Final.pdf)
- [MIS 3012 Battery Installation Standard 2025](https://mcscertified.com/wp-content/uploads/2025/02/MIS-3012-2025-V1.0.pdf)
- [MCS 001-1 Contractor Standard Issue 4.2](https://mcscertified.com/wp-content/uploads/2025/01/MCS-001-1-Issue-4.2_Final-1.pdf)
- [MCS Standards & Tools Library](https://mcscertified.com/standards-tools-library/)
- [NAPIT MCS Redeveloped Scheme Assessment Guidance and Checklist](https://www.napit.org.uk/downloads/ID8183-NAPIT-MCS-assessment-guidance-brochure-111125-V8.1.pdf)
- [NAPIT: The Redevelopment of MCS FAQs (Sept 2026)](https://www.napit.org.uk/downloads/The_Redevelopment_of_MCS_FAQs_September_2026.pdf)
- [NICEIC: risk-based surveillance and your assessment](https://niceic.com/views/redeveloped-mcs-installer-scheme-risk-based-surveillance-and-your-assessment/)
- [RECC Consumer Code (2026)](https://www.recc.org.uk/wp-content/uploads/2026/08/consumer-code.pdf)
- [Reonic: MCS redeveloped installer scheme 2026](https://reonic.com/en-gb/blog/mcs-redeveloped-installer-scheme/)
- [Planning Portal: solar panels and Building Regulations](https://www.planningportal.co.uk/permission/common-projects/solar-panels/building-regulations/)
