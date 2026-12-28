import React from 'react';
import { ArrowRight, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { FeaturesSection } from '../components/landing/FeaturesSection';
import { HowItWorksSection } from '../components/landing/HowItWorksSection';
import { CollaborationShowcase } from '../components/landing/CollaborationShowcase';
import { LandingFooter } from '../components/landing/LandingFooter';
import { LandingHeroPreview } from '../components/landing/LandingHeroPreview';
import { LandingNavbar } from '../components/landing/LandingNavbar';
import { WhyDebugBridgeSection } from '../components/landing/WhyDebugBridgeSection';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';

export const LandingPage: React.FC = () => {
  return (
    <div
      id="top"
      className="min-h-screen overflow-x-clip debugbridge-backdrop text-[#F8FAFC] antialiased"
    >
      <LandingNavbar />

      <main>
        {/* Hero Section */}
        <section className="relative overflow-hidden pb-20 pt-14 sm:pb-24 sm:pt-20">
          {/* Controlled ambient radial lighting */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-0 h-[420px] w-[760px] -translate-x-1/2 rounded-full bg-gradient-to-b from-[#8B5CF6]/20 via-[#3B82F6]/10 to-transparent blur-3xl"
          />

          <div className="relative mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="mx-auto max-w-3xl text-center">
              <Badge tone="violet" className="px-3 py-1 text-xs">
                <Sparkles className="h-3.5 w-3.5 text-[#8B5CF6]" />
                Collaborative Bug Reproduction &amp; Debugging
              </Badge>

              <h1 className="mt-6 text-4xl font-semibold tracking-tight text-[#F8FAFC] sm:text-5xl lg:text-6xl lg:leading-[1.08]">
                Find Bugs. Fix Together.{' '}
                <span className="bg-gradient-to-r from-[#C4B5FD] via-[#8B5CF6] to-[#3B82F6] bg-clip-text text-transparent">
                  Ship With Confidence.
                </span>
              </h1>

              <p className="mx-auto mt-5 max-w-2xl text-base leading-relaxed text-[#A1AFC4] sm:text-lg">
                Bring your development team together to report, investigate and resolve software bugs through one collaborative debugging platform.
              </p>

              <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">
                <Link to="/register">
                  <Button variant="primary" size="md" className="px-5 py-2.5">
                    Get Started
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </Link>
                <a href="#features">
                  <Button variant="secondary" size="md" className="px-5 py-2.5">
                    Explore Features
                  </Button>
                </a>
              </div>
            </div>

            <LandingHeroPreview />
          </div>
        </section>

        <FeaturesSection />
        <HowItWorksSection />
        <CollaborationShowcase />
        <WhyDebugBridgeSection />
      </main>

      <LandingFooter />
    </div>
  );
};
