import { appendFileSync } from "node:fs";

const rows: string[] = [];

export const record = (label: string, signature: string, outcome: string): void => {
  const link = `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
  rows.push(`| ${label} | ${outcome} | [${signature.slice(0, 12)}…](${link}) |`);
};

export const writeSummary = (title: string): void => {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (!file || rows.length === 0) return;
  const table = ["| Case | Outcome | Transaction |", "| --- | --- | --- |", ...rows].join("\n");
  appendFileSync(file, `### ${title}\n\n${table}\n\n`);
};
