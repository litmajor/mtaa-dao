import { useState, useEffect } from "react";
import { Button } from "../components/ui/button";
import { ArrowLeft, Mail, Phone, CheckCircle, Loader2, AlertCircle } from "lucide-react";
import { Link } from "react-router-dom";
import { useToast } from "@/hooks/use-toast";
import { authClient } from "@/utils/authClient";
import { isPhoneNumberInput, normalizePhoneNumber } from "@shared/phoneUtils";

const ForgotPassword = () => {
  const [emailOrPhone, setEmailOrPhone] = useState("");
  const [sent, setSent] = useState(false);
  const [otp, setOtp] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [resetComplete, setResetComplete] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [type, setType] = useState<"email" | "phone">("email");
  const { toast } = useToast();

  useEffect(() => {
    setType(isPhoneNumberInput(emailOrPhone) ? "phone" : "email");
  }, [emailOrPhone]);

  const resolvedIdentifier = () => {
    const trimmed = emailOrPhone.trim();
    return type === "phone" ? normalizePhoneNumber(trimmed) : trimmed.toLowerCase();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");

    try {
      const value = resolvedIdentifier();
      if (type === "email" && !value.includes("@")) {
        throw new Error("Please enter a valid email address or Kenyan phone number (07..., 011..., +254...)");
      }
      if (type === "phone" && !/^\+[1-9]\d{6,14}$/.test(value)) {
        throw new Error("Please enter a valid phone number");
      }

      await authClient.post("/api/auth/send-otp", {
        [type]: value,
      });

      setSent(true);
      toast("If an account matches those details, a reset code has been sent.");
    } catch (err: any) {
      setError(err.message || "Something went wrong");
      toast(`Error: ${err.message || "Failed to send reset code"}`);
    } finally {
      setIsLoading(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");

    try {
      if (!/^\d{6}$/.test(otp)) {
        throw new Error("Enter the six-digit reset code.");
      }
      if (newPassword.length < 8) {
        throw new Error("Password must be at least 8 characters long.");
      }

      await authClient.post("/api/auth/reset-password", {
        [type]: resolvedIdentifier(),
        otp,
        newPassword,
      });
      setResetComplete(true);
      toast("Your password has been reset.");
    } catch (err: any) {
      setError(err.message || "Could not reset your password.");
      toast(`Error: ${err.message || "Could not reset your password"}`);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-orange-950 to-slate-950 flex flex-col items-center justify-center p-4 relative overflow-hidden">
      {/* Subtle Background matching Login & Register */}
      <div className="absolute inset-0 overflow-hidden">
        <div className="absolute top-1/4 right-1/4 w-96 h-96 bg-gradient-to-br from-orange-600/10 to-transparent rounded-full blur-3xl" />
        <div className="absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.02)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.02)_1px,transparent_1px)] bg-[size:100px_100px]" />
        <div className="absolute top-0 left-0 right-0 h-px bg-gradient-to-r from-transparent via-orange-500/30 to-transparent" />
      </div>

      {/* MTAA DAO Logo */}
      <div className="relative z-10 mb-8 flex justify-center">
        <img src="/mtaa_dao_logos/icon_dark_lg.png" alt="MTAA DAO" className="h-20 w-20 object-contain" />
      </div>

      <div className="relative z-10 w-full max-w-md">
        <div className="bg-slate-900/40 backdrop-blur-md border border-slate-700/50 rounded-lg shadow-lg p-8">
          <Link
            to="/login"
            className="inline-flex items-center text-sm text-slate-400 hover:text-white transition-colors mb-6"
          >
            <ArrowLeft className="w-4 h-4 mr-2" />
            Back to Login
          </Link>

          <h1 className="text-3xl font-bold text-white text-center mb-2">
            Reset Password
          </h1>
          <p className="text-slate-400 text-center text-sm mb-8">
            Enter your email or Kenyan phone number (07..., 011..., or +254...) to receive a reset code.
          </p>

          {resetComplete ? (
            <div className="text-center space-y-4">
              <div className="inline-flex items-center justify-center w-14 h-14 bg-emerald-500/15 border border-emerald-500/30 rounded-full mb-2">
                <CheckCircle className="w-7 h-7 text-emerald-400" />
              </div>
              <h2 className="text-xl font-semibold text-white">Password Updated</h2>
              <p className="text-slate-400 text-sm">Your password has been reset. You can now sign in.</p>
              <Link to="/login" className="block">
                <Button className="w-full bg-orange-600 hover:bg-orange-700 text-white py-3 rounded-lg font-semibold">
                  Back to Login
                </Button>
              </Link>
            </div>
          ) : sent ? (
            <div className="text-center space-y-4">
              <div className="inline-flex items-center justify-center w-14 h-14 bg-emerald-500/15 border border-emerald-500/30 rounded-full mb-2">
                <CheckCircle className="w-7 h-7 text-emerald-400" />
              </div>
              <h2 className="text-xl font-semibold text-white">Enter Reset Code</h2>
              <p className="text-slate-400 text-sm">
                If an account matches those details, a six-digit code was sent to your {type}.
              </p>
              <form onSubmit={handleReset} className="space-y-4 text-left">
                <div>
                  <label htmlFor="reset-otp" className="block mb-2 text-sm font-medium text-slate-200">
                    Six-digit code
                  </label>
                  <input
                    id="reset-otp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    value={otp}
                    onChange={(event) => setOtp(event.target.value.replace(/\D/g, "").slice(0, 6))}
                    className="w-full px-4 py-3 rounded-lg bg-slate-800/50 border border-slate-600 text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    placeholder="000000"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="reset-new-password" className="block mb-2 text-sm font-medium text-slate-200">
                    New password
                  </label>
                  <input
                    id="reset-new-password"
                    type="password"
                    autoComplete="new-password"
                    minLength={8}
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    className="w-full px-4 py-3 rounded-lg bg-slate-800/50 border border-slate-600 text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-orange-500"
                    placeholder="At least 8 characters"
                    required
                  />
                </div>
                {error && (
                  <div role="alert" className="flex items-center gap-2 text-red-400 text-sm bg-red-500/10 border border-red-500/30 py-2.5 px-3 rounded-lg">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                )}
                <Button
                  type="submit"
                  className="w-full bg-orange-600 hover:bg-orange-700 text-white py-3 rounded-lg font-semibold"
                  disabled={isLoading}
                >
                  {isLoading ? "Resetting..." : "Reset Password"}
                </Button>
              </form>
              <Button
                type="button"
                variant="ghost"
                className="w-full text-slate-300 hover:text-white hover:bg-slate-800/50"
                onClick={() => setSent(false)}
                disabled={isLoading}
              >
                Send another code
              </Button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-6">
              <div>
                <label htmlFor="forgot-identifier" className="block mb-2 text-sm font-medium text-slate-200">
                  Email or Phone Number
                </label>
                <div className="relative">
                  <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
                    {type === "phone" ? (
                      <Phone className="w-5 h-5 text-slate-400" />
                    ) : (
                      <Mail className="w-5 h-5 text-slate-400" />
                    )}
                  </div>
                  <input
                    id="forgot-identifier"
                    type="text"
                    value={emailOrPhone}
                    onChange={(e) => setEmailOrPhone(e.target.value)}
                    className="w-full pl-12 pr-4 py-3.5 rounded-lg bg-slate-800/50 border border-slate-600 text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent transition-all"
                    placeholder="you@example.com or 0712345678 / 0112345678"
                    required
                  />
                </div>
              </div>

              {error && (
                <div role="alert" className="flex items-center gap-2 text-red-400 text-sm bg-red-500/10 border border-red-500/30 py-2.5 px-3 rounded-lg">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <Button
                type="submit"
                className="w-full bg-orange-600 hover:bg-orange-700 text-white py-3.5 rounded-lg font-semibold shadow-lg transition-all flex items-center justify-center gap-2 disabled:opacity-50"
                disabled={isLoading}
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span>Sending...</span>
                  </>
                ) : (
                  <>
                    <Mail className="w-5 h-5" />
                    <span>Send Reset Code</span>
                  </>
                )}
              </Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};

export default ForgotPassword;
