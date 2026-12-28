import React from 'react';
import {
  Activity,
  Bug,
  CheckSquare,
  FolderKanban,
  Layers,
  MessageSquare,
  Paperclip,
  Radio,
  type LucideIcon,
} from 'lucide-react';
import { Badge } from '../ui/Badge';
import { GlassCard, type CardVariant } from '../ui/GlassCard';

interface FeatureItem {
  title: string;
  description: string;
  icon: LucideIcon;
  variant: CardVariant;
  accentClass: string;
}

const FEATURES: FeatureItem[] = [
  {
    title: 'Advanced Bug Reporting',
    description:
      'Capture structured bug reports with severity, priority, expected vs. actual results, and ordered reproduction steps.',
    icon: Bug,
    variant: 'glass',
    accentClass: 'text-[#8B5CF6] bg-[#8B5CF6]/15 border-[#8B5CF6]/30',
  },
  {
    title: 'Collaborative Debugging Rooms',
    description:
      'Spin up dedicated real-time debugging rooms directly from any bug report with live participant presence.',
    icon: Radio,
    variant: 'elevated',
    accentClass: 'text-[#22D3EE] bg-[#22D3EE]/15 border-[#22D3EE]/30',
  },
  {
    title: 'Real-Time Team Chat',
    description:
      'Exchange persistent room messages instantaneously so every investigation stays synchronized across teammates.',
    icon: MessageSquare,
    variant: 'glass',
    accentClass: 'text-[#3B82F6] bg-[#3B82F6]/15 border-[#3B82F6]/30',
  },
  {
    title: 'Evidence Attachments',
    description:
      'Attach and preview screenshots, screen recordings, and diagnostic log files safely within each bug report.',
    icon: Paperclip,
    variant: 'solid',
    accentClass: 'text-[#C4B5FD] bg-[#8B5CF6]/15 border-[#8B5CF6]/30',
  },
  {
    title: 'Investigation Checklists',
    description:
      'Track verification steps and root-cause hypotheses with collaborative checklists and completion attribution.',
    icon: CheckSquare,
    variant: 'solid',
    accentClass: 'text-[#34D399] bg-[#34D399]/15 border-[#34D399]/30',
  },
  {
    title: 'Activity Timeline',
    description:
      'Review an auditable timeline of status changes, assignee updates, discussions, and attached evidence.',
    icon: Activity,
    variant: 'glass',
    accentClass: 'text-[#3B82F6] bg-[#3B82F6]/15 border-[#3B82F6]/30',
  },
  {
    title: 'Workspace Management',
    description:
      'Organize engineering teams across isolated workspaces with role-based permissions and secure member invitations.',
    icon: Layers,
    variant: 'elevated',
    accentClass: 'text-[#8B5CF6] bg-[#8B5CF6]/15 border-[#8B5CF6]/30',
  },
  {
    title: 'Project Management',
    description:
      'Scope bugs per software project with custom issue prefixes, project roles, and safe archival policies.',
    icon: FolderKanban,
    variant: 'glass',
    accentClass: 'text-[#93C5FD] bg-[#3B82F6]/15 border-[#3B82F6]/30',
  },
];

export const FeaturesSection: React.FC = () => {
  return (
    <section
      id="features"
      className="scroll-mt-20 border-t border-white/[0.08] py-20 sm:py-24"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="mx-auto max-w-2xl text-center">
          <Badge tone="violet">Platform Capabilities</Badge>
          <h2 className="mt-4 text-3xl font-semibold tracking-tight text-[#F8FAFC] sm:text-4xl">
            Everything Your Team Needs to Debug Better.
          </h2>
          <p className="mt-3 text-base text-[#A1AFC4]">
            Built around structured reproduction, shared technical evidence, and live engineering collaboration.
          </p>
        </div>

        <div className="mt-12 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {FEATURES.map((feature) => {
            const Icon = feature.icon;
            return (
              <GlassCard
                key={feature.title}
                variant={feature.variant}
                interactive
                padding="lg"
                className="flex flex-col justify-between"
              >
                <div>
                  <div
                    className={`inline-flex h-10 w-10 items-center justify-center rounded-xl border ${feature.accentClass}`}
                  >
                    <Icon className="h-5 w-5" />
                  </div>
                  <h3 className="mt-4 text-base font-semibold tracking-tight text-[#F8FAFC]">
                    {feature.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#A1AFC4]">
                    {feature.description}
                  </p>
                </div>
              </GlassCard>
            );
          })}
        </div>
      </div>
    </section>
  );
};
