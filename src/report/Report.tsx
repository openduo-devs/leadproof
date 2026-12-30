import type { ReactElement, ReactNode } from 'react';
import { APP, type Evidence, type Lead, type Settings } from '../shared/index.ts';

export interface ReportProps {
  lead: Lead;
  evidence: Evidence[];
  settings: Settings;
  /** Screenshot name to data URL. */
  images: Record<string, string>;
  css: string;
  compact: boolean;
  date: string;
}

const METHOD: Record<Evidence['method'], string> = {
  browser: 'Seen when opening the page',
  http: 'Seen when testing the address',
  lab_test: 'Lab test, not real visitor data',
  web_search: 'Web search',
};
const formatDate = (iso: string): string => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso));
const shortUrl = (url: string): string => {
  try {
    const u = new URL(url);
    return decodeURI(u.host.replace(/^www\./, '') + (u.pathname === '/' ? '' : u.pathname)).slice(0, 80);
  } catch {
    return url.slice(0, 80);
  }
};
const COUNT = ['', 'one thing', 'two things', 'three things'];

const Layout = ({ kind, children, ...p }: ReportProps & { kind: string; children: ReactNode }): ReactElement => {
  const { lead } = p;
  const from = [p.settings.name, p.settings.business].filter(Boolean).join(', ');
  const osm = lead.sources.some((s) => s.provider === 'openstreetmap');
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <title>{`${kind}: ${lead.name}`}</title>
        <style dangerouslySetInnerHTML={{ __html: p.css }} />
      </head>
      <body className={p.compact ? 'compact' : undefined}>
        <div className="top">
          <strong>{kind}</strong>
          <span>{formatDate(p.date)}</span>
        </div>
        <h1 dir="auto" className={lead.name.length > 48 ? 'long' : undefined}>{lead.name}</h1>
        <p className="where" dir="auto">{[...new Set([lead.address ?? lead.city, lead.website.status === 'has_website' && lead.website.url ? shortUrl(lead.website.url) : ''].filter(Boolean))].join('  |  ')}</p>
        {children}
        {(from || p.settings.contact) && (
          <p className="contact" dir="auto">
            {from && <>Prepared by <b>{from}</b>. </>}
            {p.settings.contact && <>Questions? {p.settings.contact}</>}
          </p>
        )}
        <div className="notes">
          <p>Based only on public pages on the date shown. Things may have changed since. We did not log in, send forms or contact anyone.</p>
          {osm && (
            <p>
              Business details from OpenStreetMap, <a href={APP.osm.attributionUrl}>{APP.osm.attribution}</a>, available under the Open Database License.
            </p>
          )}
        </div>
      </body>
    </html>
  );
};

export const WebsiteReport = (p: ReportProps): ReactElement => {
  const { lead, evidence, images } = p;
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const down = lead.problems[0]?.type === 'site_down';
  const mobile = images['mobile.jpg'];
  const desktop = images['desktop.jpg'];
  const count = lead.problems.length;
  return (
    <Layout {...p} kind="Website review">
      <p className="lead">
        {down
          ? 'We tried to open your website and it did not load. Here is what we saw and what to do about it.'
          : `We opened your website on a phone-sized and a computer-sized screen. ${count === 1 ? 'This is the one thing' : `These are the ${COUNT[count]}`} we would fix.`}
      </p>
      {(mobile || desktop) && (
        <div className="shots">
          {mobile && <figure><img className="phone" src={mobile} alt="" /><figcaption>Your home page on a phone, {formatDate(shotDate(evidence, 'screenshot_mobile') ?? p.date)}</figcaption></figure>}
          {desktop && <figure><img src={desktop} alt="" /><figcaption>The same page on a computer</figcaption></figure>}
        </div>
      )}
      <ol className="problems">
        {lead.problems.map((problem, i) => {
          const cited = problem.evidenceIds.map((id) => byId.get(id)).filter((e): e is Evidence => Boolean(e) && !e!.check.startsWith('screenshot'));
          return (
            <li key={i}>
              <h3><span>{i + 1}</span>{problem.title}</h3>
              <p>{problem.problem}</p>
              <p className="pair"><b>Why it matters:</b> {problem.why}</p>
              <p className="pair"><b>What to do:</b> {problem.fix}</p>
              {cited.map((e) => (
                <p className="measure" key={e.id}>
                  {problem.problem.includes(e.display) ? '' : `${e.display} `}
                  {METHOD[e.method]}, {formatDate(e.capturedAt)}. Ref {e.id}.
                </p>
              ))}
              {!cited.length && <p className="measure">Visible in the pictures on this page. Ref {problem.evidenceIds.join(', ')}.</p>}
            </li>
          );
        })}
      </ol>
      {lead.fixFirst && (
        <section className="first">
          <h2>What to fix first</h2>
          <p>{lead.fixFirst}</p>
        </section>
      )}
    </Layout>
  );
};
const shotDate = (evidence: Evidence[], check: Evidence['check']): string | undefined => evidence.find((e) => e.check === check)?.capturedAt;

const distance = (m: number): string => (m < 950 ? `about ${Math.max(50, Math.round(m / 50) * 50)} m away` : `about ${(m / 1000).toFixed(1)} km away`);

export const NoWebsiteReport = (p: ReportProps): ReactElement => {
  const { lead } = p;
  const info = lead.noWebsite!;
  const problem = lead.problems[0];
  return (
    <Layout {...p} kind="Online search review">
      <p className="lead">{info.summary}</p>
      <h2>What we found when searching</h2>
      <ul className="plain">
        {lead.website.searches.slice(0, 4).map((s, i) => (
          <li key={i} dir="auto">
            Search for "{s.query}": {s.found}
            {s.urls.length > 0 && <small>{s.urls.slice(0, 3).map((u, j) => <span key={u}>{j > 0 && ', '}<a href={u}>{shortUrl(u)}</a></span>)}</small>}
          </li>
        ))}
        {lead.website.socialUrls.length > 0 && (
          <li>Social page: <a href={lead.website.socialUrls[0]}>{shortUrl(lead.website.socialUrls[0]!)}</a></li>
        )}
      </ul>
      {problem && (<><h2>Why a website may help</h2><p>{problem.why} {problem.fix}</p></>)}
      {info.competitors.length > 0 && (
        <>
          <h2>Nearby businesses with a website listed</h2>
          <ul className="plain">
            {info.competitors.map((c) => (
              <li key={c.sourceUrl} dir="auto">
                <b>{c.name}</b>{c.distanceMeters !== undefined && `, ${distance(c.distanceMeters)}`}
                <small><a href={c.websiteUrl}>{shortUrl(c.websiteUrl)}</a>, source: <a href={c.sourceUrl}>{shortUrl(c.sourceUrl)}</a></small>
              </li>
            ))}
          </ul>
        </>
      )}
      <h2>What a simple website could include</h2>
      <dl className="outline">
        {info.outline.map((o) => <div key={o.section}><dt>{o.section}</dt><dd>{o.purpose}</dd></div>)}
      </dl>
    </Layout>
  );
};
