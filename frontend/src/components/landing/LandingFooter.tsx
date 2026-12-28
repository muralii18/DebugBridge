import React from 'react';
import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { BrandLogo } from '../BrandLogo';
import { Button } from '../ui/Button';

export const LandingFooter: React.FC = () => {
  return (
    <>
      {/* Final Call-To-Action */}
      <section className="border-t border-white/[0.08] py-20 sm:py-24">
        <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8">
          <div className="relative overflow-hidden rounded-3xl border border-[#8B5CF6]/35 bg-gradient-to-br from-[#8B5CF6]/20 via-[#151E33]/90 to-[#3B82F6]/15 px-6 py-12 text-center shadow-glass backdrop-blur-xl sm:px-12 sm:py-16">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -top-24 left-1/2 h-48 w-96 -translate-x-1/2 rounded-full bg-[#8B5CF6]/25 blur-3xl"
            />
            <div className="relative">
              <h2 className="text-3xl font-semibold tracking-tight text-[#F8FAFC] sm:text-4xl">
                Ready to Debug Smarter?
              </h2>
              <p className="mx-auto mt-3 max-w-xl text-base text-[#A1AFC4]">
                Bring your team together and make software debugging more collaborative.
              </p>
              <div className="mt-8 flex flex-wrap items-center justify-center gap-3.5">
                <Link to="/register">
                  <Button variant="primary" size="md" className="px-5 py-2.5">
                    Get Started
                    <ArrowRight className="h-4 w-4" />
                  </Button>
                </Link>
                <Link to="/login">
                  <Button variant="secondary" size="md" className="px-5 py-2.5">
                    Sign In
                  </Button>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className="border-t border-white/[0.08] bg-[#0B1020] py-12">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col gap-8 md:flex-row md:items-start md:justify-between">
            <div className="max-w-sm space-y-3">
              <BrandLogo />
              <p className="text-sm leading-relaxed text-[#718096]">
                A collaborative bug reproduction and real-time debugging platform built for software engineering teams.
              </p>
            </div>

            <nav
              aria-label="Footer Navigation"
              className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm"
            >
              <a
                href="#features"
                className="text-[#A1AFC4] transition-colors hover:text-[#F8FAFC]"
              >
                Features
              </a>
              <a
                href="#about"
                className="text-[#A1AFC4] transition-colors hover:text-[#F8FAFC]"
              >
                About
              </a>
              <Link
                to="/login"
                className="text-[#A1AFC4] transition-colors hover:text-[#F8FAFC]"
              >
                Sign In
              </Link>
              <Link
                to="/register"
                className="text-[#A1AFC4] transition-colors hover:text-[#F8FAFC]"
              >
                Register
              </Link>
            </nav>
          </div>

          <div className="mt-10 border-t border-white/[0.08] pt-6 text-xs text-[#718096]">
            &copy; {new Date().getFullYear()} DebugBridge. All rights reserved.
          </div>
        </div>
      </footer>
    </>
  );
};
