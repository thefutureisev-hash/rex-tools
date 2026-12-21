/**
 * The Notes & Exclusions page of the solar quotations. Written so that the scope is what is written:
 * anything not described in the Scope of Works or the Cost Summary is not included.
 *
 * Plain text, one paragraph per entry; the PDF lays it out over as many pages as it needs.
 */

export type TermsKind = 'residential' | 'commercial' | 'developer';

export interface TermsOptions {
  kind: TermsKind;
  validityDays: number;
  /** e.g. "20 January 2027" */
  validUntil: string;
  /** AC works stop at the AC isolator (developer quotes with AC works switched off) */
  acByOthers?: boolean;
  /** G99 rather than G98 */
  g99?: boolean;
}

export interface TermsSection { heading: string; paragraphs: string[] }

const client = (k: TermsKind) => (k === 'residential' ? 'you' : 'the client');
const Client = (k: TermsKind) => (k === 'residential' ? 'You' : 'The client');
const clients = (k: TermsKind) => (k === 'residential' ? 'your' : "the client's");

export function notesAndExclusions(o: TermsOptions): TermsSection[] {
  const k = o.kind;
  const home = k === 'residential';
  const site = home ? 'the property' : 'the site';
  const out: TermsSection[] = [];

  out.push({
    heading: 'Basis of this quotation',
    paragraphs: [
      `This quotation covers only the equipment and works expressly described in the Scope of Works and the Cost Summary. Anything not expressly described there is not included, even if it is needed to complete ${home ? 'the wider works at the property' : 'the wider project'}, and even if it is not listed below. The exclusions below are examples only and are not a complete list.`,
      `This quotation replaces any earlier discussions, emails, drawings, specifications or estimates. They do not form part of the agreement unless this quotation expressly refers to them.`,
      `Any change to the scope must be agreed in writing. Additional work, including work found to be needed because of conditions that could not reasonably be seen when quoting, is a variation: it will be priced and agreed with ${client(k)} before it is carried out, and may change the programme.`,
    ],
  });

  out.push({
    heading: 'Assumptions',
    paragraphs: [
      `The price assumes that: the roof and structure are sound and able to take the system; the existing electrical installation is safe, compliant and adequately earthed, with space for the new equipment; there is clear, safe access to the roof, the electrical intake and the cable routes; and the works can be carried out in one continuous visit during normal working hours (Monday to Friday, 8am to 5pm).${home ? '' : ' Power, water, welfare facilities, a secure storage area and parking are provided free of charge.'}`,
      `If an assumption proves wrong, the extra work needed is a variation. Return visits caused by ${home ? 'access not being available or the property not being ready' : 'the site not being ready, access not being available or the work of other trades'} are chargeable.`,
    ],
  });

  out.push({
    heading: 'Electrical works',
    paragraphs: [
      o.acByOthers
        ? `AC works are not included. REX's work ends at the AC isolator next to each inverter, left ready for connection. The AC cable from the isolator to the fuse board, the connection, any new or altered fuse board, and the related testing and certification are by ${clients(k)} electrician.`
        : `The AC connection is made to the existing fuse board / consumer unit where there is a spare way and it is suitable, unless a new board is itemised.`,
      `Not included unless itemised: new or replacement consumer units or distribution boards; main fuse, cut-out, meter or supply upgrades; earthing and bonding upgrades; additional RCD protection; submains; and putting right existing defects. Defects found during testing will be reported, and must be put right before REX can energise and certify the system.`,
      `Cables are run on the surface in trunking or conduit where they cannot easily be concealed. Chasing walls, concealing cables, lifting floors and boxing in are not included.`,
    ],
  });

  out.push({
    heading: 'Monitoring and data',
    paragraphs: [
      `Monitoring is connected by a wired data cable from the inverter to ${clients(k)} internet router${home ? '' : ' or data point'}, where shown in the scope. Wireless (Wi-Fi) connections, Wi-Fi extenders, mesh systems, powerline adapters, new data points, routers, SIM or 4G devices and the internet service itself are not included. ${Client(k)} must provide a working internet connection for monitoring; REX is not responsible for loss of monitoring caused by changes to the network, router or internet service.`,
    ],
  });

  out.push({
    heading: 'Roof, structure and making good',
    paragraphs: [
      `Not included unless itemised: structural surveys and calculations, strengthening, roof repairs or replacement, waterproofing, re-felting, lead work, gutters and fascias, and approvals relating to existing roof warranties. REX will tell ${client(k)} if a structural assessment is needed and the cost before going ahead.`,
      `Older or weathered tiles and slates can break when lifted. Breakages caused by their condition are replaced at cost where matching tiles are available; REX is not responsible for an exact colour or style match.`,
      `Making good is limited to sealing the holes REX makes. Plastering, decorating and replacing finishes are not included. REX is not responsible for existing damage or defects in the building.`,
      `Asbestos: REX will not disturb suspected asbestos. Asbestos surveys, testing and removal are not included, and any delay caused is a variation.`,
    ],
  });

  out.push({
    heading: 'Access and lifting',
    paragraphs: [
      `Not included unless itemised: scaffolding, MEWPs, cranes, hoists, specialist lifting, roof edge protection beyond REX's own, traffic management, road closures, permits, licences and parking charges. Where scaffolding is included, it is for the solar works only and for the period quoted.`,
    ],
  });

  out.push({
    heading: 'DNO, planning and approvals',
    paragraphs: [
      `REX includes the ${o.g99 ? 'G99 application' : 'G98 notification (or G99 application where required)'} to the distribution network operator (DNO). REX cannot guarantee the DNO's acceptance, its timescale, or that export will not be limited. DNO fees, network studies, reinforcement, export limitation devices and any changes the DNO requires are not included.`,
      `Planning permission, listed building and conservation area consents, landlord, freeholder and building owner permissions, party wall agreements and building insurance notifications are ${clients(k)} responsibility.`,
      `MCS certification is included where shown in the scope. Registration for export payments (such as the Smart Export Guarantee) is ${clients(k)} responsibility; REX supplies the certificates needed.`,
    ],
  });

  out.push({
    heading: 'Generation, savings and programme',
    paragraphs: [
      `Generation, savings and payback figures are estimates for guidance only. They depend on weather, shading, how electricity is used and future energy prices, and are not guaranteed.`,
      `Installation dates are estimates. REX is not liable for delays caused by weather, equipment supply, the DNO, ${home ? 'access to the property' : 'other trades, the site programme'} or anything else outside its reasonable control.`,
    ],
  });

  out.push({
    heading: 'Equipment, guarantees and warranties',
    paragraphs: [
      `Equipment is supplied as stated or an equivalent of equal or better specification. It remains REX's property until it has been paid for in full.`,
      `REX guarantees its installation workmanship for one year from completion. Equipment is covered by the manufacturers' warranties, on their terms, which may require registration. Guarantees and warranties do not cover damage from misuse, alterations or work by others, storms, pests, lack of maintenance or faults in the existing installation.`,
      `REX holds public liability and professional indemnity insurance.`,
    ],
  });

  out.push({
    heading: 'Other exclusions',
    paragraphs: [
      `Not included unless itemised: battery storage, EV charging, bird protection, removal or disposal of existing equipment, servicing, maintenance, cleaning, out-of-hours or weekend working, and any work to other buildings.`,
    ],
  });

  out.push({
    heading: 'Validity and payment',
    paragraphs: [
      `This quotation is valid for ${o.validityDays} days, until ${o.validUntil}. After that the price and availability may be reviewed. Payment is due at each stage of the payment schedule.${home ? '' : ' Late payment may attract interest and compensation under the Late Payment of Commercial Debts (Interest) Act 1998.'}`,
      ...(home
        ? [
            'As a consumer, you have the right to cancel within 14 days of accepting this quotation, under the Consumer Contracts Regulations 2013. If you ask REX to start work within that period, you may have to pay for work already done and equipment ordered for you. Nothing in this quotation affects your statutory rights.',
          ]
        : []),
    ],
  });

  return out;
}
