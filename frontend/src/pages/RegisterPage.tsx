import React, { useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Briefcase,
  Check,
  Eye,
  EyeOff,
  Lock,
  Mail,
  User,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { BrandLogo } from '../components/BrandLogo';
import { Button } from '../components/ui/Button';
import { GlassCard } from '../components/ui/GlassCard';
import { Input } from '../components/ui/Input';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../services/api';

export const RegisterPage: React.FC = () => {
  const { register } = useAuth();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [jobTitle, setJobTitle] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const passwordChecks = {
    length: password.length >= 8,
    upper: /[A-Z]/.test(password),
    lower: /[a-z]/.test(password),
    number: /[0-9]/.test(password),
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);
    setFieldErrors({});

    const trimmedName = fullName.trim();
    const normalizedEmail = email.trim().toLowerCase();
    const nextFieldErrors: Record<string, string> = {};

    if (trimmedName.length < 2 || !/[a-zA-Z0-9]/.test(trimmedName)) {
      nextFieldErrors.fullName = 'Full name must be at least 2 characters.';
    }

    if (!normalizedEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalizedEmail)) {
      nextFieldErrors.email = 'Please enter a valid email address.';
    }

    if (
      !passwordChecks.length ||
      !passwordChecks.upper ||
      !passwordChecks.lower ||
      !passwordChecks.number
    ) {
      nextFieldErrors.password =
        'Password must be at least 8 characters with uppercase, lowercase, and a number.';
    }

    if (password !== confirmPassword) {
      nextFieldErrors.confirmPassword = 'Passwords do not match.';
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setErrorMessage('Please fix the highlighted fields below.');
      return;
    }

    setSubmitting(true);
    try {
      await register({
        fullName: trimmedName,
        email: normalizedEmail,
        password,
        jobTitle: jobTitle.trim() || undefined,
      });
    } catch (error) {
      if (error instanceof ApiError) {
        setErrorMessage(error.message);
        if (error.errors) {
          const mapped: Record<string, string> = {};
          for (const detail of error.errors) {
            mapped[detail.field] = detail.message;
          }
          setFieldErrors(mapped);
        }
      } else {
        setErrorMessage('Registration failed. Please check your connection and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const renderRequirement = (met: boolean, label: string) => (
    <span
      className={[
        'inline-flex items-center gap-1 text-[11px]',
        met ? 'text-[#34D399]' : 'text-[#718096]',
      ].join(' ')}
    >
      <Check className="h-3 w-3" />
      {label}
    </span>
  );

  return (
    <div className="flex min-h-screen flex-col justify-center debugbridge-backdrop px-4 py-12 text-[#F8FAFC] sm:px-6">
      <div className="mx-auto w-full max-w-md space-y-6">
        <div className="flex flex-col items-center text-center">
          <BrandLogo />
          <h1 className="mt-6 text-2xl font-semibold tracking-tight text-[#F8FAFC]">
            Create your account
          </h1>
          <p className="mt-1.5 text-sm text-[#A1AFC4]">
            Join DebugBridge to inspect issues, releases, and live service telemetry.
          </p>
        </div>

        <GlassCard variant="elevated" padding="lg">
          <form onSubmit={handleSubmit} className="space-y-4" noValidate>
            {errorMessage && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-xl border border-[#F87171]/35 bg-[#F87171]/10 px-3.5 py-3 text-xs text-[#F87171]"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{errorMessage}</span>
              </div>
            )}

            <div>
              <label
                htmlFor="reg-name"
                className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
              >
                Full name
              </label>
              <Input
                id="reg-name"
                type="text"
                autoComplete="name"
                required
                surface="solid"
                icon={User}
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Alex Rivera"
              />
              {fieldErrors.fullName && (
                <p className="mt-1 text-xs text-[#F87171]">{fieldErrors.fullName}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="reg-email"
                className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
              >
                Work email
              </label>
              <Input
                id="reg-email"
                type="email"
                autoComplete="email"
                required
                surface="solid"
                icon={Mail}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="alex@debugbridge.dev"
              />
              {fieldErrors.email && (
                <p className="mt-1 text-xs text-[#F87171]">{fieldErrors.email}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="reg-job"
                className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
              >
                Role / Job title <span className="text-[#718096]">(optional)</span>
              </label>
              <Input
                id="reg-job"
                type="text"
                autoComplete="organization-title"
                surface="solid"
                icon={Briefcase}
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
                placeholder="Staff Engineer"
              />
            </div>

            <div>
              <label
                htmlFor="reg-password"
                className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
              >
                Password
              </label>
              <div className="relative">
                <Input
                  id="reg-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  surface="solid"
                  icon={Lock}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Create a strong password"
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-lg p-1 text-[#718096] hover:text-[#F8FAFC] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
                {renderRequirement(passwordChecks.length, '8+ chars')}
                {renderRequirement(passwordChecks.upper, 'Uppercase')}
                {renderRequirement(passwordChecks.lower, 'Lowercase')}
                {renderRequirement(passwordChecks.number, 'Number')}
              </div>
              {fieldErrors.password && (
                <p className="mt-1 text-xs text-[#F87171]">{fieldErrors.password}</p>
              )}
            </div>

            <div>
              <label
                htmlFor="reg-confirm"
                className="mb-1.5 block text-xs font-medium text-[#A1AFC4]"
              >
                Confirm password
              </label>
              <Input
                id="reg-confirm"
                type={showPassword ? 'text' : 'password'}
                autoComplete="new-password"
                required
                surface="solid"
                icon={Lock}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter password"
              />
              {fieldErrors.confirmPassword && (
                <p className="mt-1 text-xs text-[#F87171]">{fieldErrors.confirmPassword}</p>
              )}
            </div>

            <Button
              type="submit"
              variant="primary"
              size="md"
              disabled={submitting}
              className="w-full mt-2"
            >
              {submitting ? 'Creating account...' : 'Create account'}
              {!submitting && <ArrowRight className="h-4 w-4" />}
            </Button>
          </form>

          <div className="mt-5 border-t border-white/[0.10] pt-4 text-center text-xs text-[#A1AFC4]">
            Already have an account?{' '}
            <Link
              to="/login"
              className="font-medium text-[#C4B5FD] hover:text-[#F8FAFC] underline-offset-4 hover:underline"
            >
              Sign in
            </Link>
          </div>
        </GlassCard>
      </div>
    </div>
  );
};
