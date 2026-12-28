import React from 'react';
import {
  CheckSquare,
  MessageSquare,
  Paperclip,
  Radio,
  Send,
  Users,
  Wifi,
} from 'lucide-react';
import { Badge } from '../ui/Badge';
import { GlassCard } from '../ui/GlassCard';

const SHOWCASE_PARTICIPANTS = [
  {
    name: 'Elena Rostova',
    initials: 'ER',
    role: 'Lead',
    tone: 'violet' as const,
    connections: '2 tabs active',
  },
  {
    name: 'Marcus Chen',
    initials: 'MC',
    role: 'Contributor',
    tone: 'blue' as const,
    connections: '1 connection',
  },
  {
    name: 'Priya Nair',
    initials: 'PN',
    role: 'Triager',
    tone: 'cyan' as const,
    connections: '1 connection',
  },
];

const SHOWCASE_MESSAGES = [
  {
    sender: 'Elena Rostova',
    initials: 'ER',
    time: '14:22',
    own: false,
    content:
      'Reproduced on staging with two parallel GET requests. Refresh token rotation triggered twice before single-flight guard.',
  },
  {
    sender: 'Marcus Chen',
    initials: 'MC',
    time: '14:23',
    own: true,
    content:
      'Uploaded the network trace HAR log in Evidence #2 and ticked the cookie persistence check.',
  },
  {
    sender: 'Priya Nair',
    initials: 'PN',
    time: '14:24',
    own: false,
    content:
      'Confirmed retry completes cleanly once refresh promise resolves. Ready to move CORE-42 to Resolved after final pass.',
  },
];

export const CollaborationShowcase: React.FC = () => {
  return (
    <section className="border-t border-white/[0.08] py-20 sm:py-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12">
          {/* Left Narrative */}
          <div className="space-y-5 lg:col-span-5">
            <Badge tone="cyan" dot>
              Real-Time Debugging Rooms
            </Badge>
            <h2 className="text-3xl font-semibold tracking-tight text-[#F8FAFC] sm:text-4xl">
              Debug Together in Live Synchronized Rooms.
            </h2>
            <p className="text-base leading-relaxed text-[#A1AFC4]">
              Every bug report can launch a dedicated debugging room. Teammates join with real-time presence tracking, exchange persistent chat messages, and reference the bug&apos;s reproduction steps, evidence, and checklists in one place.
            </p>

            <div className="space-y-3 pt-2">
              {[
                {
                  icon: Users,
                  text: 'Multi-tab live participant presence scoped strictly to authorized project members.',
                },
                {
                  icon: MessageSquare,
                  text: 'Instant Socket.IO team chat persisted in PostgreSQL with full message history.',
                },
                {
                  icon: Paperclip,
                  text: 'Direct link back to attached screenshots, videos, logs, and checklist progress.',
                },
              ].map((item) => {
                const Icon = item.icon;
                return (
                  <div key={item.text} className="flex items-start gap-3">
                    <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-white/[0.12] bg-white/[0.06] text-[#8B5CF6]">
                      <Icon className="h-3.5 w-3.5" />
                    </div>
                    <p className="text-sm text-[#A1AFC4]">{item.text}</p>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Live Debugging Room Preview */}
          <div className="relative lg:col-span-7">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-4 rounded-3xl bg-gradient-to-tr from-[#8B5CF6]/20 via-[#3B82F6]/15 to-transparent blur-2xl opacity-70"
            />

            <GlassCard
              variant="elevated"
              padding="none"
              className="relative overflow-hidden border-white/[0.14]"
            >
              {/* Room Header */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/[0.10] bg-[#11182A]/90 px-5 py-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[#8B5CF6]">
                      CORE-42
                    </span>
                    <Badge tone="success" dot>
                      Active
                    </Badge>
                    <Badge tone="cyan">
                      <Wifi className="h-3 w-3" />
                      Connected
                    </Badge>
                  </div>
                  <p className="mt-1 text-sm font-semibold text-[#F8FAFC]">
                    Session refresh race on concurrent API requests
                  </p>
                </div>

                <div className="flex items-center gap-1.5 rounded-lg border border-white/[0.10] bg-white/[0.05] px-2.5 py-1 text-xs text-[#A1AFC4]">
                  <Radio className="h-3.5 w-3.5 text-[#22D3EE]" />
                  <span>3 active</span>
                </div>
              </div>

              {/* Room Body */}
              <div className="grid grid-cols-1 md:grid-cols-12">
                {/* Left Sidebar: Presence & Investigation Context */}
                <div className="space-y-4 border-b border-white/[0.10] bg-[#11182A]/60 p-4 md:col-span-5 md:border-b-0 md:border-r">
                  <div>
                    <div className="flex items-center justify-between text-xs font-semibold text-[#F8FAFC]">
                      <span>Participants</span>
                      <span className="text-[#22D3EE]">3 live</span>
                    </div>
                    <div className="mt-2.5 space-y-2">
                      {SHOWCASE_PARTICIPANTS.map((participant) => (
                        <div
                          key={participant.name}
                          className="flex items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-[#151E33]/85 px-2.5 py-2"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/15 bg-[#8B5CF6]/20 text-[11px] font-semibold text-[#F8FAFC]">
                              {participant.initials}
                            </span>
                            <div className="min-w-0">
                              <p className="truncate text-xs font-medium text-[#F8FAFC]">
                                {participant.name}
                              </p>
                              <p className="text-[10px] text-[#718096]">
                                {participant.connections}
                              </p>
                            </div>
                          </div>
                          <Badge tone={participant.tone}>{participant.role}</Badge>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Investigation Context */}
                  <div className="rounded-xl border border-white/[0.08] bg-[#151E33]/70 p-3">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#F8FAFC]">
                      <CheckSquare className="h-3.5 w-3.5 text-[#34D399]" />
                      <span>Investigation Context</span>
                    </div>
                    <p className="mt-1.5 text-[11px] text-[#A1AFC4]">
                      Checklist: 2 of 3 items completed
                    </p>
                    <p className="mt-1 text-[11px] text-[#718096]">
                      Evidence: auth-trace.log · refresh-seq.png
                    </p>
                  </div>
                </div>

                {/* Right Pane: Real-Time Room Chat */}
                <div className="flex flex-col justify-between bg-[#0B1020]/80 p-4 md:col-span-7">
                  <div className="mb-3 flex items-center justify-between">
                    <span className="text-xs font-semibold text-[#F8FAFC]">
                      Room Chat
                    </span>
                    <span className="text-[11px] text-[#718096]">
                      Sample Room Preview
                    </span>
                  </div>

                  <div className="space-y-3">
                    {SHOWCASE_MESSAGES.map((msg) => (
                      <div
                        key={msg.sender + msg.time}
                        className={`flex gap-2 ${
                          msg.own ? 'flex-row-reverse' : 'flex-row'
                        }`}
                      >
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/15 bg-[#8B5CF6]/25 text-[10px] font-semibold text-[#F8FAFC]">
                          {msg.initials}
                        </div>
                        <div
                          className={`max-w-[85%] ${
                            msg.own ? 'text-right' : 'text-left'
                          }`}
                        >
                          <div className="mb-0.5 text-[10px] text-[#718096]">
                            {msg.own ? 'You' : msg.sender} · {msg.time}
                          </div>
                          <div
                            className={`rounded-xl border px-3 py-2 text-left text-xs leading-relaxed text-[#F8FAFC] ${
                              msg.own
                                ? 'border-[#8B5CF6]/40 bg-[#8B5CF6]/15'
                                : 'border-white/[0.10] bg-[#151E33]/95'
                            }`}
                          >
                            {msg.content}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Visual Composer Bar */}
                  <div className="mt-4 flex items-center gap-2 rounded-xl border border-white/[0.10] bg-[#11182A]/90 px-3 py-2">
                    <span className="flex-1 truncate text-xs text-[#718096]">
                      Message the debugging room...
                    </span>
                    <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-[#8B5CF6] text-[#F8FAFC]">
                      <Send className="h-3.5 w-3.5" />
                    </span>
                  </div>
                </div>
              </div>
            </GlassCard>
          </div>
        </div>
      </div>
    </section>
  );
};
