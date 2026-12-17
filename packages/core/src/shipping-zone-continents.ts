export const shippingContinentCodes = ["AF", "AN", "AS", "EU", "NA", "OC", "SA"] as const;

export type ShippingContinentCode = (typeof shippingContinentCodes)[number];

// Country membership and order follow WooCommerce 11.3.2's continents.php. A few country
// codes occur in more than one group, so the first group is authoritative, as in WC_Countries.
const continentCountryCodes: Record<ShippingContinentCode, string> = {
  AF: "AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG EH ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RE RW SC SD SH SL SN SO SS ST SZ TD TG TN TZ UG YT ZA ZM ZW",
  AN: "AQ BV GS HM TF",
  AS: "AE AF AM AZ BD BH BN BT CC CN CX CY GE HK ID IL IN IO IQ IR JO JP KG KH KP KR KW KZ LA LB MM MN MO MV MY NP OM PH PK PS QA SA SG SY TH TJ TL TM TW UZ VN YE",
  EU: "AD AL AT AX BA BE BG BY CH CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM TR UA VA XK",
  NA: "AG AI AW BB BL BM BQ BS BZ CA CR CU CW DM DO GD GL GP GT HN HT JM KN KY LC MF MQ MS MX NI PA PM PR SV SX TC TT US VC VG VI",
  OC: "AS AU CK FJ FM GU KI MH MP NC NF NR NU NZ PF PG PN PW SB TK TO TV UM VU WF WS",
  SA: "AR BO BR CL CO EC FK GF GY PE PY SR UY VE",
};

const continentByCountry = new Map<string, ShippingContinentCode>();
for (const continentCode of shippingContinentCodes) {
  for (const countryCode of continentCountryCodes[continentCode].split(" ")) {
    if (!continentByCountry.has(countryCode)) {
      continentByCountry.set(countryCode, continentCode);
    }
  }
}

export function shippingContinentForCountryCode(countryCode: string) {
  return continentByCountry.get(countryCode.trim().toUpperCase());
}
