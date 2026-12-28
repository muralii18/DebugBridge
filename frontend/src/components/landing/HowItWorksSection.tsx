import React from 'react';
import { Bug, CheckCircle2, Radio } from 'lucide-react';
import { Badge } from '../ui/Badge';
import { GlassCard } from '../ui/GlassCard';

const WORKFLOW_STEPS = [
  {
    number: '01',
    title: 'Report the Bug',
    description:
      'Capture the problem with detailed descriptions, expected results, actual results and reproduction steps.',
    icon: Bug,
    tone: 'text-[#C4B5FD] border-[#8B5CF6]/35 bg-[#8B5CF6]/15',
  },
  {
    number: '02',
    title: 'Investigate Together',
    description:
      'Create debugging rooms, invite team members, exchange messages and share evidence.',
    icon: Radio,
    tone: 'text-[#67E8F9] border-[#22D3EE]/35 bg-[#22D3EE]/15',
  },
  {
    number: '03',
    title: 'Resolve with Confidence',
    description:
      'Track investigation progress, update bug status and maintain the activity history.',
    icon: CheckCircle2,
    tone: 'text-[#34D399] border-[#34D399]/35 bg-[#34D399]/15',
  },
];

export const HowItWorksSection: React.FC = () => {
  return (
    <section
      id="how-it-works"
      className="scroll-mt-20 border-t border-white/[0.08] bg-[#11182A]/35 py-20 sm:py-24"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-2xl text-center">
          <Badge tone="blue">Workflow</Badge>
          <h2 className="mt-4 text-3xl font-semibold tracking-tight text-[#F8FAFC] sm:text-4xl">
            From Bug Discovery to Resolution.
          </h2>
          <p className="mt-3 text-base text-[#A1AFC4]">
            A clear, repeatable process connecting initial triage through collaborative root-cause verification.
          </p>
        </div>

        <div className="relative mt-14">
          {/* Desktop horizontal connector */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-10 right-10 top-12 hidden h-px bg-gradient-to-r from-[#8B5CF6]/45 via-[#3B82F6]/45 to-[#34D399]/45 lg:block"
          />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            {WORKFLOW_STEPS.map((step) => {
              const Icon = step.icon;
              return (
                <GlassCard
                  key={step.number}
                  variant="glass"
                  interactive
                  padding="lg"
                  className="relative"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-sm font-semibold tracking-wider text-[#8B5CF6]">
                      {step.number}
                    </span>
                    <div
                      className={`flex h-10 w-10 items-center justify-center rounded-xl border ${step.tone}`}
                    >
                      <Icon className="h-5 w-5" />
                    </div>
                  </div>

                  <h3 className="mt-5 text-lg font-semibold tracking-tight text-[#F8FAFC]">
                    {step.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#A1AFC4]">
                    {step.description}
                  </p>
                </GlassCard>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
};
