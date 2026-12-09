import { useState, useEffect } from 'react';
import { login, getServerProfile } from '@/lib/api';
import { Lock, Mail, Eye, EyeOff } from 'lucide-react';
import ServerLogo from '@/components/branding/ServerLogo';
import { ServerProfile } from '@shared/types';
import { toast } from '@/lib/toast';

export default function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [branding, setBranding] = useState<ServerProfile | null>(null);

  useEffect(() => {
    getServerProfile()
      .then((res) => setBranding(res.data.result || null))
      .catch(() => { });
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const { data } = await login(email, password);
      if (!data.success || !data.result?.access_token) throw new Error('Sign-in failed.');
      localStorage.setItem('auth_token', data.result.access_token);
      toast.success('Signed in.');
      onLogin();
    } catch {
      toast.error('Invalid credentials. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-5">
      <div className="glass-panel w-full max-w-md p-5 sm:p-10">
        {/* Logo */}
        <div className="flex flex-col items-center mb-10">
          <ServerLogo key={branding?.logoUrl} src={branding?.logoUrl} className="mb-4 h-14 w-14 rounded-2xl" iconClassName="h-8 w-8"
            fallbackClassName="bg-[#f38020] shadow-[0_0_30px_rgba(243,128,32,0.4)]" />
          <h1 className="w-full break-words text-center text-2xl font-bold text-white">{branding?.name || 'Zephra CloudGate'}</h1>
          <p className="text-sm text-slate-400 mt-1">Sign in to your control plane</p>
        </div>

        <form onSubmit={handleLogin} className="space-y-5">
          {/* Email */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 ml-0.5">Email</label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type="email" required value={email} onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@example.com"
                className="input-glass pl-12"
              />
            </div>
          </div>

          {/* Password */}
          <div>
            <label className="block text-xs font-semibold text-slate-300 mb-1.5 ml-0.5">Password</label>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type={showPass ? 'text' : 'password'} required value={password} onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="input-glass pl-12 pr-10"
              />
              <button type="button" onClick={() => setShowPass(!showPass)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white">
                {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>


          <button type="submit" disabled={loading} className="btn-orange w-full justify-center mt-2">
            {loading ? <span className="w-4 h-4 rounded-full border-2 border-white/50 border-t-white animate-spin" /> : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}
