// Slack report version EB2 for the Manager EBITDA page (B2C > Manager EBITDA), added 1 Dec 2026.
//
// Same as EB1 (header, one native table per team, each team's picture in its own thread), plus two
// columns in the Combined view: "Nov rev" and "Nov cost", just before "EBITDA Nov" (the latest
// month's own revenue and cost per manager / senior manager). The server builds both versions from
// one read (api/send-report.mjs, ebitda_manager_view: `messages` = EB1, `messagesNov` = EB2); in a
// single-month view the two are the same. EB1 (ebitdaManagerReportVersion.js) is left as it was.
//
// This file is permanent once shipped, like every other report version: edit a new file, not this one.

const arrows = t => String(t || '').replace(/:ebitda_up:\s?/g, '▲ ').replace(/:ebitda_down:\s?/g, '▼ ')

function cellText(c) {
  if (!c) return ''
  if (c.type === 'raw_text') return String(c.text || '')
  if (c.type === 'rich_text') {
    const parts = []
    const walk = els => (els || []).forEach(e => {
      if (e.type === 'emoji') parts.push(e.name === 'ebitda_up' ? '▲' : e.name === 'ebitda_down' ? '▼' : '')
      else if (e.type === 'text') parts.push(String(e.text || ''))
      else if (e.elements) walk(e.elements)
    })
    walk(c.elements)
    return parts.join('').replace(/\s+/g, ' ').trim()
  }
  return ''
}

function buildEbitdaManagerV2(ctx) {
  const msgs = (ctx && (ctx.messagesNov || ctx.messages)) || []
  return msgs.map((m, i) => {
    const blocks = m.blocks || []
    const key = i === 0 ? 'summary' : 'team_' + i
    if (i === 0) {
      const sec = blocks.find(b => b.type === 'section')
      const cx = blocks.find(b => b.type === 'context')
      return {
        key, label: 'Summary',
        text: m.text,
        fields: sec && sec.fields ? sec.fields.map(f => arrows(f.text)) : null,
        context: cx && cx.elements && cx.elements[0] ? arrows(cx.elements[0].text) : '',
        blocks: m.blocks,
      }
    }
    const cx = blocks.find(b => b.type === 'context')
    const tb = blocks.find(b => b.type === 'table')
    const rows = tb ? tb.rows.map(r => r.map(cellText)) : []
    return {
      key, label: m.text,
      text: '*' + m.text + '*' + (cx && cx.elements && cx.elements[0] ? '\n' + arrows(cx.elements[0].text) : ''),
      table: rows.length ? { columns: rows[0], rows: rows.slice(1), arrowCols: [rows[0].length - 1] } : null,
      blocks: m.blocks,
      threadPng: m.threadPng || null,
    }
  })
}

export const EBITDA_MANAGER_VERSION_V2 = {
  id: 'ebitda_manager_v2',
  code: 'EB2',
  msgKeys: ['summary', 'team_1', 'team_2', 'team_3', 'team_4'],
  name: 'Manager EBITDA + Nov revenue and cost',
  tagline: 'Same as EB1, plus "Nov rev" and "Nov cost" just before "EBITDA Nov" in the Combined view.',
  what: [
    'Message 1: revenue, cost, EBITDA and managers in profit, for the Online and Offline teams together',
    'Messages 2 and 3: one native table each for the Online team and the Offline team, managers sorted by EBITDA with a green or red arrow',
    'Combined view: "Nov rev" and "Nov cost" columns just before "EBITDA Nov" (also in the senior manager table)',
    "Each team's picture (EBITDA cell filled green or red, with the same columns) goes in that team's own thread",
    'Read from the sheet at the moment you open this, so it always matches the page',
  ],
  build: buildEbitdaManagerV2,
}
