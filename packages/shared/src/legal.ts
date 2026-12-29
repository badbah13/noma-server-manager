/**
 * Terms of Use, Privacy Policy and the local acceptance gate.
 * The documents are plain English and describe what Noma really does. The acceptance record
 * lives in the Noma data folder and stores only the accepted document version and the time.
 */

export const LEGAL_VERSION = '1.0';
export const LEGAL_UPDATED_DATE = '28 December 2026';

export type LegalDocumentId = 'terms' | 'privacy';

export interface LegalSection {
  heading: string;
  paragraphs: string[];
}

export interface LegalDocument {
  id: LegalDocumentId;
  title: string;
  version: string;
  updated: string;
  summary: string;
  sections: LegalSection[];
}

export interface LegalAcceptanceRecord {
  version: string;
  acceptedAt: string;
}

export interface LegalGateState {
  currentVersion: string;
  acceptedVersion: string | null;
  acceptedAt: string | null;
  needsAcceptance: boolean;
  documents: LegalDocument[];
}

export const LEGAL_DOCUMENTS: LegalDocument[] = [
  {
    id: 'terms',
    title: 'Terms of Use',
    version: LEGAL_VERSION,
    updated: LEGAL_UPDATED_DATE,
    summary: 'The simple rules for using Noma Server Manager.',
    sections: [
      {
        heading: 'What Noma is',
        paragraphs: [
          'Noma Server Manager is a free, open source desktop app that helps you create, run, back up and manage Minecraft servers on your own computer.',
          'Noma runs on your computer. It has no accounts, no cloud service, no ads and no tracking.',
        ],
      },
      {
        heading: 'Your game accounts and servers',
        paragraphs: [
          'You must own or have permission to use every Minecraft account, server, world, mod, plugin and other file you add to Noma.',
          'You must follow the Minecraft terms and the rules of the server software, mods and plugins you use.',
        ],
      },
      {
        heading: 'Not affiliated with Minecraft',
        paragraphs: [
          'Noma is not affiliated with, endorsed by or connected to Mojang Studios, Microsoft or Minecraft. Minecraft is a trademark of Mojang Synergies AB.',
        ],
      },
      {
        heading: 'Your responsibility',
        paragraphs: [
          'You control your servers, settings, network access and backups. Keep your own copies of worlds that matter to you.',
          'Do not use Noma to break the law, harm others or share files you do not have the right to share.',
        ],
      },
      {
        heading: 'Phone remote and external access',
        paragraphs: [
          'The phone remote works only on your local network and is protected by your passcode. Choose a passcode and keep it private.',
          'If you enable external access, tunnels or port forwarding, you decide who can reach your server. You are responsible for your network and router settings.',
        ],
      },
      {
        heading: 'Updates and Fix app',
        paragraphs: [
          'Noma can check GitHub for a newer Noma release. Fix app downloads the Setup file for the exact installed version from GitHub when you ask for it.',
          'Third-party services have their own terms. This includes GitHub, Modrinth, Eclipse Adoptium, Discord, Minecraft download hosts and any relay you configure.',
        ],
      },
      {
        heading: 'No warranty',
        paragraphs: [
          'Noma is provided as it is. To the extent the law allows, the people who make Noma are not responsible for lost worlds, lost data, server downtime or other damage from using the app.',
          'Backups are saved on your own computer by default. They can still be lost if your disk fails or is deleted. Keep your own copies of important worlds.',
        ],
      },
      {
        heading: 'Changes and acceptance',
        paragraphs: [
          'Noma may update these Terms of Use and the Privacy Policy. When the document version changes, Noma asks you to accept the new version before you can use the app again.',
          'If you do not accept, you cannot use Noma Server Manager. Declining does not delete your data, servers or settings. You can open these documents again and accept later.',
        ],
      },
    ],
  },
  {
    id: 'privacy',
    title: 'Privacy Policy',
    version: LEGAL_VERSION,
    updated: LEGAL_UPDATED_DATE,
    summary: 'What stays on your computer and what leaves it when you use a feature.',
    sections: [
      {
        heading: 'The short version',
        paragraphs: [
          'Noma does not collect your personal data. There is no Noma account, no Noma cloud, no advertising, no analytics and no telemetry or crash reporting.',
          'Noma does not sell your data and does not send your servers, worlds, settings or logs to the people who make Noma.',
        ],
      },
      {
        heading: 'What stays on your computer',
        paragraphs: [
          'Your data stays in the Noma data folder on your computer. On Windows this is normally %APPDATA%\\NomaServerManager.',
          'This includes server records, worlds and server folders that Noma creates or imports inside its data folder, configurations, backups, downloaded Java runtimes, themes, settings, profiles, schedules, logs and cache.',
          'Secrets such as the Discord webhook and tunnel credentials are encrypted with a key stored on your computer. Passwords are stored as hashes, not plain text.',
          'Backups are stored locally on your own computer by default, in the Noma backup folder or a folder you choose. Automatic backups are off until you turn them on for a server.',
          'The acceptance record for these documents is stored in the data folder as legal-acceptance.json. It contains the accepted document version and the time you accepted it.',
          'Server folders you choose outside the Noma data folder stay where you put them. Noma does not upload them to any Noma service.',
        ],
      },
      {
        heading: 'Phone remote on your local network',
        paragraphs: [
          'When phone remote is enabled, Noma opens a local network server on your computer (port 8765 by default). The Noma Remote phone app on the same Wi-Fi connects directly to your computer.',
          'The phone must enter your 6-digit passcode. Five wrong passcodes lock sign-in for 5 minutes. This feature does not use a Noma cloud.',
          'Other devices on your network that can reach the port still need the passcode. Keep your passcode private.',
        ],
      },
      {
        heading: 'When Noma uses the internet',
        paragraphs: [
          'Noma makes network requests only for features you use or trigger. These requests go to third-party services. Those services can see your IP address, the time of the request and normal request details such as the app user agent.',
          'Noma does not add an account ID, installation ID or tracking ID to these requests.',
        ],
      },
      {
        heading: 'Update check and Fix app (GitHub)',
        paragraphs: [
          'By default Noma checks GitHub Releases for a newer Noma version every 3 days. You can choose another interval, including Never, and you can press Check for updates now.',
          'The check sends one request to api.github.com for the Noma repository, with the app version in the user agent. No installation ID is sent. GitHub sees your IP address and request time.',
          'When you press Fix app, Noma looks up the exact installed version on GitHub and downloads that release Setup file from GitHub. GitHub sees the request. The Setup file is stored in the Noma runtime folder under Local AppData and is removed after the repair.',
        ],
      },
      {
        heading: 'Downloads for servers, Java, mods and plugins',
        paragraphs: [
          'When you create, import or update a server, search or download mods, plugins or modpacks, or download Java, Noma contacts the provider you use. Files are saved on your computer.',
          'These providers include Mojang and Minecraft download hosts, Fabric, Forge, NeoForge, PaperMC, PurpurMC, Modrinth and Eclipse Adoptium. The request tells the provider which version or project you asked for, along with normal request details like your IP address and user agent.',
        ],
      },
      {
        heading: 'Public IP and connectivity checks',
        paragraphs: [
          'Noma checks your public IP address on startup and about every 15 minutes for the External access page. The default services are api.ipify.org and ipv4.icanhazip.com. You can change the service list in the settings.',
          'Those services see your IP address and request details, and return your public IP address. Noma stores that address locally.',
          'If you configure a connectivity probe address, Noma contacts that address to test whether your server can be reached from the internet. The probe operator sees the request.',
        ],
      },
      {
        heading: 'Tunnels and relays',
        paragraphs: [
          'If you turn on a tunnel, Noma connects outbound to the relay address you configure and sends your Minecraft server traffic through that relay. The relay operator can see connection data such as IP addresses and the traffic that passes through the relay.',
          'If you use the Bore.pub option, Noma downloads the Bore helper from GitHub and stores it in the Noma data folder. Your traffic goes to the Bore.pub service.',
        ],
      },
      {
        heading: 'Discord notifications',
        paragraphs: [
          'Discord notifications are optional. If you save a Discord webhook URL, Noma sends messages to that webhook when the events you enabled happen, such as a server start, stop, crash, backup, player join or update news.',
          'Discord sees the message and normal request details like your IP address. The webhook URL is encrypted on your computer and is never shown in full again.',
        ],
      },
      {
        heading: 'What Noma never does',
        paragraphs: [
          'Noma has no accounts, no cloud sync, no ads, no analytics, no telemetry and no crash reports. Noma does not track you across apps or websites.',
          'Noma does not sell or share your data with the people who make Noma. Links you click open in your normal browser, not through a Noma tracking service.',
        ],
      },
      {
        heading: 'Your choices and changes',
        paragraphs: [
          'You can set automatic update checks to Never, leave features off, remove your Discord webhook, and reset or delete your Noma data in Settings.',
          'If you decline these documents, Noma does not delete anything. You cannot use the app until you accept.',
          'When the Privacy Policy changes, its version changes and Noma asks you to accept the new version. The accepted version and date are shown in Settings under Legal.',
          'Noma is open source. Privacy questions can be raised on the project GitHub repository issue tracker.',
        ],
      },
    ],
  },
];

/** Validates a saved acceptance record. Missing, broken or undated records are ignored. */
export function normalizeLegalAcceptance(value: unknown): LegalAcceptanceRecord | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.version !== 'string' || record.version.trim() === '') return null;
  if (typeof record.acceptedAt !== 'string' || !Number.isFinite(Date.parse(record.acceptedAt))) return null;
  return { version: record.version.trim(), acceptedAt: record.acceptedAt };
}

/** True when there is no valid acceptance for the current document version. */
export function needsLegalAcceptance(
  accepted: LegalAcceptanceRecord | null | undefined,
  currentVersion: string = LEGAL_VERSION,
): boolean {
  if (!accepted) return true;
  const record = normalizeLegalAcceptance(accepted);
  if (!record) return true;
  return record.version !== currentVersion;
}

export function buildLegalGateState(
  accepted: LegalAcceptanceRecord | null,
  currentVersion: string = LEGAL_VERSION,
): LegalGateState {
  const record = accepted ? normalizeLegalAcceptance(accepted) : null;
  return {
    currentVersion,
    acceptedVersion: record?.version ?? null,
    acceptedAt: record?.acceptedAt ?? null,
    needsAcceptance: needsLegalAcceptance(record, currentVersion),
    documents: LEGAL_DOCUMENTS.map((doc) => ({ ...doc })),
  };
}
