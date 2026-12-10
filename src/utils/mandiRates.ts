export type MandiRate = {
  crop: "Wheat" | "Cotton" | "Rice" | "Maize" | "Sugarcane";
  urdu_name: string;
  rate_per_40kg_pkr: number;
  change_pct: number;
};

const COMMODITIES: Array<{
  crop: MandiRate["crop"];
  urdu_name: string;
  base_rate: number;
}> = [
  { crop: "Wheat", urdu_name: "گندم", base_rate: 2850 },
  { crop: "Cotton", urdu_name: "کپاس", base_rate: 7200 },
  { crop: "Rice", urdu_name: "چاول", base_rate: 4300 },
  { crop: "Maize", urdu_name: "مکئی", base_rate: 2350 },
  { crop: "Sugarcane", urdu_name: "گنا", base_rate: 550 },
];

function hash(value: string) {
  return Array.from(value).reduce((result, character) => (
    (result * 31 + character.charCodeAt(0)) >>> 0
  ), 7);
}

export function getMandiRates(province: string, district: string): MandiRate[] {
  const region = `${province}:${district}`;
  const factor = 0.96 + (hash(region) % 81) / 1000;
  const trendSeed = hash(`${region}:market`);

  return COMMODITIES.map((commodity, index) => {
    const trend = (trendSeed + index * 13) % 3;
    const magnitude = ((hash(`${region}:${commodity.crop}:change`) % 25) + 1) / 10;

    return {
      crop: commodity.crop,
      urdu_name: commodity.urdu_name,
      rate_per_40kg_pkr: Math.round((commodity.base_rate * factor) / 10) * 10,
      change_pct: trend === 0 ? magnitude : trend === 1 ? -magnitude : 0,
    };
  });
}
