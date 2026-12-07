export const runtime = 'edge'
// app/api/mediation/popunder/route.ts
// ══════════════════════════════════════════════════════════════════
// POPUNDERS ARE DISABLED NETWORK-WIDE (owner decision, 6 Dec 2026).
//
// Popunders hurt reader experience, Google Search/Discover and AdSense
// approval. This endpoint now always returns no codes, so older copies of
// the WordPress plugin or tv-tracker.js that still call it inject nothing,
// even if a 'popunder' placement exists in demand_partner_placements.
// The 'popunder' position has also been removed from the Ad Networks and
// Ad Units screens. To re-enable, restore this file from git history.
// ══════════════════════════════════════════════════════════════════
import { NextResponse } from 'next/server'

const HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Cache-Control': 'public, max-age=300',
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: HEADERS })
}

export async function GET() {
  return NextResponse.json({ codes: [], code: '', disabled: true }, { headers: HEADERS })
}
