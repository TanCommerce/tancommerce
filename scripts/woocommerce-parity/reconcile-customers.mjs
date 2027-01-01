import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const maxRows = 100_000;
const supportedReferenceVersions = new Set(["11.4.1", "11.4.2"]);
const sourceId = (value) => Number.isSafeInteger(value) && value > 0;
const targetId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value);

function validObservation(row) {
  if (!targetId(row.evidenceRef) || typeof row.observedAt !== "string") {
    return false;
  }
  const time = Date.parse(row.observedAt);
  return Number.isFinite(time) && new Date(time).toISOString() === row.observedAt;
}

function emailKey(value) {
  if (typeof value !== "string" || value.length > 254 || value !== value.trim()) {
    return null;
  }
  const parts = value.split("@");
  if (
    parts.length !== 2 ||
    !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(parts[0]) ||
    parts[0].startsWith(".") ||
    parts[0].endsWith(".") ||
    parts[0].includes("..") ||
    !/^(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/.test(parts[1])
  ) {
    return null;
  }
  return `${parts[0]}@${parts[1].toLowerCase()}`;
}

function index(rows, key, valid) {
  if (!Array.isArray(rows) || rows.length > maxRows) {
    throw new Error("Invalid input list.");
  }
  const result = new Map();
  for (const row of rows) {
    const id = row?.[key];
    if (!valid(id) || result.has(id)) {
      throw new Error("Invalid or duplicate identity.");
    }
    result.set(id, row);
  }
  return result;
}

function repeatedEmails(rows) {
  const seen = new Set();
  const repeated = new Set();
  for (const row of rows) {
    const email = emailKey(row.email);
    if (email && seen.has(email)) {
      repeated.add(email);
    }
    if (email) {
      seen.add(email);
    }
  }
  return repeated;
}

/** Compare supplied customer mappings with independently collected host observations. */
export function reconcileCustomers(snapshot, mapping, observations) {
  if (!supportedReferenceVersions.has(snapshot?.woocommerceVersion)) {
    throw new Error("Unsupported reference version.");
  }
  const sources = index(snapshot.customers, "id", sourceId);
  const mappings = index(mapping?.customers, "sourceId", sourceId);
  const targets = index(observations, "targetId", targetId);
  const mappedTargets = new Set();
  for (const row of mappings.values()) {
    if (!targetId(row.targetId) || mappedTargets.has(row.targetId)) {
      throw new Error("Invalid or duplicate target mapping.");
    }
    mappedTargets.add(row.targetId);
  }
  const sourceDuplicates = repeatedEmails(sources.values());
  const targetDuplicates = repeatedEmails(targets.values());
  const rows = [];
  for (const id of new Set([...sources.keys(), ...mappings.keys()])) {
    const source = sources.get(id);
    const mapped = mappings.get(id);
    const target = mapped && targets.get(mapped.targetId);
    const differences = [];
    if (!source) {
      differences.push("missing_source");
    }
    if (!mapped) {
      differences.push("missing_mapping");
    }
    if (mapped && !target) {
      differences.push("missing_target");
    }
    if (source) {
      const email = emailKey(source.email);
      if (!email) {
        differences.push("invalid_source_email");
      } else if (sourceDuplicates.has(email)) {
        differences.push("ambiguous_source_email");
      }
    }
    if (target) {
      const email = emailKey(target.email);
      if (!email) {
        differences.push("invalid_target_email");
      } else if (targetDuplicates.has(email)) {
        differences.push("ambiguous_target_email");
      }
      if (target.emailVerified !== true) {
        differences.push("target_email_unverified");
      }
      if (!validObservation(target)) {
        differences.push("invalid_observation_evidence");
      }
      if (source && email && emailKey(source.email) !== email) {
        differences.push("email_mismatch");
      }
    }
    rows.push({ sourceId: id, targetId: mapped?.targetId ?? null, differences });
  }
  const unmappedTargets = [...targets.keys()].filter((id) => !mappedTargets.has(id));
  return {
    referenceVersion: snapshot.woocommerceVersion,
    canCutOver: false,
    counts: { source: sources.size, mappings: mappings.size, observations: targets.size },
    matches: rows.every((row) => !row.differences.length) && !unmappedTargets.length,
    rows,
    unmappedTargets,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 5) {
      throw new Error("Expected three files.");
    }
    const inputs = await Promise.all(
      process.argv.slice(2).map(async (path) => JSON.parse(await readFile(path, "utf8"))),
    );
    const report = reconcileCustomers(...inputs);
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
    if (!report.matches) {
      process.exitCode = 1;
    }
  } catch {
    process.stderr.write("Could not validate the customer snapshot, mappings or observations.\n");
    process.exitCode = 2;
  }
}
