import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { Loader } from '../components/ui';

interface P { company: string; providers: { label: string; features: string[]; docs: string }[]; retentionDays: number; attachments: boolean; voiceCalls: boolean; updated: string }

/** Privacy notice for the AI assistant — lists the AI providers actually configured (decision D1: named providers only). */
export default function Privacy() {
  const [p, setP] = useState<P | null>(null);
  useEffect(() => void api.get<P>('/api/privacy').then(setP), []);
  if (!p) return <Loader />;
  return (
    <div className="privacy">
      <div className="eyebrow">{p.company}</div>
      <h1 className="page-title">Privacy notice — AI assistant</h1>
      <p className="page-sub">Draft for approval by {p.company}'s legal team. Generated from the platform's current configuration on {new Date(p.updated).toLocaleDateString('en-GB', { dateStyle: 'long' })}.</p>
      <h2>What the assistant does</h2>
      <p>Hulul AI answers questions about the financial data you are allowed to see in this platform. It reads that data with your own permissions — never more than you can see on screen — and it cannot change anything without your explicit confirmation.</p>
      <h2>Which AI providers receive data</h2>
      {p.providers.length ? (
        <ul>{p.providers.map((x) => <li key={x.label}><b>{x.label}</b> — {x.features.join(', ')} (<a href={x.docs} target="_blank" rel="noopener noreferrer">provider documentation</a>)</li>)}</ul>
      ) : <p>No AI provider is configured at the moment; the assistant is not processing any data.</p>}
      <p>These providers process data outside Saudi Arabia (typically in the United States or the European Union). Only the providers listed here are used; the AI owner must update this notice before another provider is added.</p>
      <h2>What is sent to them</h2>
      <ul>
        <li>Your questions and the assistant's previous answers in the same conversation.</li>
        <li>Figures and records from the dashboards, data issues and payment requests that you are allowed to see, when they are needed to answer.</li>
        <li>A text description of the page you have open (tables, chart values, form fields — never password, code or card fields).</li>
        {p.attachments ? <li>Files you attach to a message (their extracted text; images are read by the provider).</li> : <li>File attachments are switched off.</li>}
        {p.voiceCalls ? <li>During a voice call, your voice is streamed to the voice provider, and the conversation is transcribed.</li> : null}
      </ul>
      <p>Passwords, one-time codes, card numbers, account numbers and API keys are removed automatically before anything is sent or stored.</p>
      <h2>What is stored, and for how long</h2>
      <ul>
        <li>Your conversations and notes are stored in this platform and visible only to you. Conversations are deleted after {p.retentionDays} days without activity; you can delete them at any time.</li>
        <li>Usage records (time, provider, model, tokens, cost) are kept for cost control and security monitoring. Every question and every confirmed change is recorded in the audit log.</li>
        <li>An administrator can erase all AI records of a user on request.</li>
      </ul>
      <h2>Not advice</h2>
      <p>The assistant provides information from {p.company}'s internal reports. It is not financial, tax or legal advice.</p>
      <p><Link to="/">Back to the platform</Link></p>
    </div>
  );
}
