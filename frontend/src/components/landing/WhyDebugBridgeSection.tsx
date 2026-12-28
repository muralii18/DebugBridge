import React from 'react';
import { Check, Code2, Compass, Users } from 'lucide-react';
import { Badge } from '../ui/Badge';
import { GlassCard } from '../ui/GlassCard';

const AUDIENCE_GROUPS = [
  {
    title: 'Developers',
    subtitle: 'Focused workflows for fast root-cause analysis.',
    icon: Code2,
    accent: 'text-[#C4B5FD] border-[#8B5CF6]/35 bg-[#8B5CF6]/15',
    benefits: [
      'Organize bug investigations.',
      'Share technical evidence.',
      'Collaborate with teammates.',
    ],
  },
  {
    title: 'Project Leads',
    subtitle: 'Clear visibility across active software defects.',
    icon: Compass,
    accent: 'text-[#93C5FD] border-[#3B82F6]/35 bg-[#3B82F6]/15',
    benefits: [
      'Monitor bug progress.',
      'Coordinate investigations.',
      'Maintain visibility into project issues.',
    ],
  },
  {
    title: 'Development Teams',
    subtitle: 'Shared context without scattered threads or files.',
    icon: Users,
    accent: 'text-[#67E8F9] border-[#22D3EE]/35 bg-[#22D3EE]/15',
    benefits: [
      'Keep bug discussions organized.',
      'Centralize evidence and history.',
      'Collaborate in one platform.',
    ],
  },
];

export const WhyDebugBridgeSection: React.FC = () => {
  return (
    <section
      id="about"
      className="scroll-mt-20 border-t border-white/[0.08] bg-[#11182A]/35 py-20 sm:py-24"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-2xl text-center">
          <Badge tone="violet">Why DebugBridge</Badge>
          <h2 className="mt-4 text-3xl font-semibold tracking-tight text-[#F8FAFC] sm:text-4xl">
            Built for Every Role in the Debugging Loop.
          </h2>
          <p className="mt-3 text-base text-[#A1AFC4]">
            Align engineers, triagers, and leads around shared reproduction details and transparent resolution history.
          </p>
        </div>

        <div className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-3">
          {AUDIENCE_GROUPS.map((group) => {
            const Icon = group.icon;
            return (
              <GlassCard
                key={group.title}
                variant="glass"
                interactive
                padding="lg"
                className="flex flex-col"
              >
                <div
                  className={`inline-flex h-11 w-11 items-center justify-center rounded-xl border ${group.accent}`}
                >
                  <Icon className="h-5 w-5" />
                </div>

                <h3 className="mt-5 text-lg font-semibold text-[#F8FAFC]">
                  {group.title}
                </h3>
                <p className="mt-1 text-sm text-[#718096]">{group.subtitle}</p>

                <ul className="mt-5 space-y-3 border-t border-white/[0.08] pt-5">
                  {group.benefits.map((benefit) => (
                    <li
                      key={benefit}
                      className="flex items-start gap-2.5 text-sm text-[#A1AFC4]"
                    >
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-[#8B5CF6]" />
                      <span>{benefit}</span>
                    </li>
                  ))}
                </ul>
              </GlassCard>
            );
          })}
        </div>
      </div>
    </section>
  );
};
