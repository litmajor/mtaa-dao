import React, { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAccount, useDisconnect, useConnect } from 'wagmi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Camera, CheckCircle2, ShieldAlert, Wallet, Users } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { authClient } from '@/utils/authClient';

export function ProfileTab() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { address, isConnected } = useAccount();
  const { disconnect } = useDisconnect();
  const { connect, connectors } = useConnect();
  const injectedConnector = connectors.find((connector: any) => connector.name.toLowerCase().includes('injected') || connector.id === 'injected');

  const [formData, setFormData] = useState({
    firstName: '',
    lastName: '',
    username: '',
  });

  const { data: profile, isLoading } = useQuery({
    queryKey: ['profile'],
    queryFn: async () => {
      const data = await authClient.get<any>('/api/profile');
      const u = data?.user || data;
      setFormData({
        firstName: u?.firstName || '',
        lastName: u?.lastName || '',
        username: u?.username || '',
      });
      return data;
    },
  });

  const { data: kycStatus, refetch: refetchKyc } = useQuery({
    queryKey: ['kyc-status'],
    queryFn: async () => {
      try {
        return await authClient.get<any>('/api/kyc/status');
      } catch {
        return { tier: 'none', status: 'unverified' };
      }
    },
  });

  const [kycForm, setKycForm] = useState({ fullName: '', idNumber: '', country: 'KE' });
  const submitBasicKyc = useMutation({
    mutationFn: async () => {
      return authClient.post('/api/kyc/basic', kycForm);
    },
    onSuccess: () => {
      toast({ title: 'Basic KYC submitted', description: 'Your verification status has been updated.' });
      void refetchKyc();
    },
    onError: (err: Error) => {
      toast({ title: 'KYC submission failed', description: err.message, variant: 'destructive' });
    },
  });

  const { data: followers } = useQuery({
    queryKey: ['followers', profile?.user?.id],
    queryFn: async () => {
      const res = await fetch(`/api/user-follows/${profile?.user?.id}/followers`);
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!profile?.user?.id,
  });

  const { data: following } = useQuery({
    queryKey: ['following', profile?.user?.id],
    queryFn: async () => {
      const res = await fetch(`/api/user-follows/${profile?.user?.id}/following`);
      if (!res.ok) return [];
      return res.json();
    },
    enabled: !!profile?.user?.id,
  });

  const updateProfile = useMutation({
    mutationFn: async (data: typeof formData) => {
      const res = await authClient.put<any>('/api/profile/update', {
        firstName: data.firstName,
        lastName: data.lastName,
      });

      if (data.username && data.username !== profile?.user?.username) {
        await authClient.put('/api/profile/username', { username: data.username.trim() });
      }

      return res;
    },
    onSuccess: () => {
      toast({ title: 'Profile updated successfully' });
      qc.invalidateQueries({ queryKey: ['profile'] });
    },
    onError: (err: Error) => {
      toast({ title: 'Error updating profile', description: err.message, variant: 'destructive' });
    },
  });

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    // TODO: Wire to real S3 bucket upload endpoint
    const formData = new FormData();
    formData.append('avatar', file);

    toast({
      title: 'Uploading avatar...',
      description: 'Storage bucket integration pending.',
    });
    
    // Simulate upload
    // const res = await fetch('/api/upload', { method: 'POST', body: formData });
    // const { url } = await res.json();
    // await fetch('/api/profile', { method: 'PUT', body: JSON.stringify({ profileImageUrl: url }) });
  };

  if (isLoading) return <div className="p-8 text-center text-gray-400">Loading profile...</div>;

  const user = profile?.user;

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <Card className="bg-slate-900/90 border-slate-800 backdrop-blur-md">
        <CardHeader>
          <CardTitle className="text-xl font-bold text-white">KYC Identity Verification</CardTitle>
          <CardDescription className="text-slate-400">
            Current Tier: <span className="text-white font-semibold uppercase">{kycStatus?.tier || 'none'}</span>
            {kycStatus?.dailyLimit ? ` • Daily Limit: $${Number(kycStatus.dailyLimit).toLocaleString()}` : ''}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label className="text-slate-300">Full Legal Name</Label>
              <Input
                className="bg-slate-950 border-slate-800 text-white"
                placeholder="Jane Wanjiku"
                value={kycForm.fullName}
                onChange={(e) => setKycForm((f) => ({ ...f, fullName: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-slate-300">National ID / Passport</Label>
              <Input
                className="bg-slate-950 border-slate-800 text-white"
                placeholder="ID / Passport number"
                value={kycForm.idNumber}
                onChange={(e) => setKycForm((f) => ({ ...f, idNumber: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-slate-300">Country Code</Label>
              <Input
                className="bg-slate-950 border-slate-800 text-white"
                placeholder="KE"
                value={kycForm.country}
                onChange={(e) => setKycForm((f) => ({ ...f, country: e.target.value.toUpperCase() }))}
              />
            </div>
          </div>
          <Button
            onClick={() => submitBasicKyc.mutate()}
            disabled={submitBasicKyc.isPending || !kycForm.fullName || !kycForm.idNumber}
            className="bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white"
          >
            {submitBasicKyc.isPending ? 'Submitting KYC…' : 'Submit Basic KYC'}
          </Button>
        </CardContent>
      </Card>

      <Card className="bg-black/40 border-white/10 backdrop-blur-md">
        <CardHeader>
          <CardTitle className="text-xl font-bold text-white">Personal Information</CardTitle>
          <CardDescription className="text-gray-400">Update your basic profile details and public persona.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-8">
          
          {/* Avatar Section */}
          <div className="flex items-center gap-6">
            <div className="relative group">
              <Avatar className="w-24 h-24 border-2 border-white/10">
                <AvatarImage src={user?.profilePicture} />
                <AvatarFallback className="bg-primary/20 text-primary text-2xl">
                  {user?.firstName?.[0] || 'U'}
                </AvatarFallback>
              </Avatar>
              <label className="absolute inset-0 flex items-center justify-center bg-black/60 rounded-full opacity-0 group-hover:opacity-100 cursor-pointer transition-opacity">
                <Camera className="w-6 h-6 text-white" />
                <input type="file" className="hidden" accept="image/*" onChange={handleAvatarUpload} />
              </label>
            </div>
            <div>
              <h3 className="text-lg font-medium text-white">{user?.firstName} {user?.lastName}</h3>
              <p className="text-sm text-gray-400 mb-2">{user?.email}</p>

              <div className="flex flex-wrap items-center gap-2 mb-2">
                {user?.username ? (
                  <Badge variant="secondary" className="bg-white/10 text-white border-white/10">@{user.username}</Badge>
                ) : null}
                {user?.signInMethod ? (
                  <Badge variant="outline" className="border-white/10 text-gray-200 capitalize">
                    {user.signInMethod}
                  </Badge>
                ) : null}
                {(user?.authProviders || []).map((provider: string) => (
                  <Badge key={provider} variant="outline" className="border-white/10 text-gray-200 capitalize">
                    {provider}
                  </Badge>
                ))}
              </div>
              
              <div className="flex items-center gap-4 text-sm mt-1 mb-2">
                <div className="flex items-center text-gray-300">
                  <span className="font-bold text-white mr-1">{followers?.length || 0}</span> Followers
                </div>
                <div className="flex items-center text-gray-300">
                  <span className="font-bold text-white mr-1">{following?.length || 0}</span> Following
                </div>
              </div>

              {kycStatus?.tier && kycStatus.tier !== 'none' ? (
                <Badge variant="outline" className="bg-emerald-500/10 text-emerald-400 border-emerald-500/30">
                  <CheckCircle2 className="w-3 h-3 mr-1 inline" /> KYC: {String(kycStatus.tier).toUpperCase()} ({kycStatus.status || 'active'})
                </Badge>
              ) : (
                <Badge variant="outline" className="bg-amber-500/10 text-amber-300 border-amber-500/30">
                  <ShieldAlert className="w-3 h-3 mr-1 inline" /> KYC Unverified
                </Badge>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="space-y-2">
              <Label className="text-gray-300">First Name</Label>
              <Input 
                className="bg-white/5 border-white/10 text-white"
                value={formData.firstName}
                onChange={e => setFormData({ ...formData, firstName: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label className="text-gray-300">Last Name</Label>
              <Input 
                className="bg-white/5 border-white/10 text-white"
                value={formData.lastName}
                onChange={e => setFormData({ ...formData, lastName: e.target.value })}
              />
            </div>
            <div className="space-y-2">
              <Label className="text-gray-300">Username</Label>
              <Input 
                className="bg-white/5 border-white/10 text-white"
                value={formData.username}
                onChange={e => setFormData({ ...formData, username: e.target.value })}
              />
            </div>
          </div>

          <Button 
            onClick={() => updateProfile.mutate(formData)}
            disabled={updateProfile.isPending}
            className="w-full md:w-auto bg-primary hover:bg-primary/90 text-primary-foreground"
          >
            {updateProfile.isPending ? 'Saving...' : 'Save Changes'}
          </Button>
        </CardContent>
      </Card>

      <Card className="bg-slate-900/90 border-slate-800 backdrop-blur-md">
        <CardHeader>
          <CardTitle className="text-xl font-bold text-white">KYC Identity Verification</CardTitle>
          <CardDescription className="text-slate-400">
            Current Tier: <span className="text-white font-semibold uppercase">{kycStatus?.tier || 'none'}</span>
            {kycStatus?.dailyLimit ? ` • Daily Limit: $${Number(kycStatus.dailyLimit).toLocaleString()}` : ''}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label className="text-slate-300">Full Legal Name</Label>
              <Input
                className="bg-slate-950 border-slate-800 text-white"
                placeholder="Jane Wanjiku"
                value={kycForm.fullName}
                onChange={(e) => setKycForm((f) => ({ ...f, fullName: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-slate-300">National ID / Passport</Label>
              <Input
                className="bg-slate-950 border-slate-800 text-white"
                placeholder="ID / Passport number"
                value={kycForm.idNumber}
                onChange={(e) => setKycForm((f) => ({ ...f, idNumber: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-slate-300">Country Code</Label>
              <Input
                className="bg-slate-950 border-slate-800 text-white"
                placeholder="KE"
                value={kycForm.country}
                onChange={(e) => setKycForm((f) => ({ ...f, country: e.target.value.toUpperCase() }))}
              />
            </div>
          </div>
          <Button
            onClick={() => submitBasicKyc.mutate()}
            disabled={submitBasicKyc.isPending || !kycForm.fullName || !kycForm.idNumber}
            className="bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white"
          >
            {submitBasicKyc.isPending ? 'Submitting KYC…' : 'Submit Basic KYC'}
          </Button>
        </CardContent>
      </Card>

      <Card className="bg-black/40 border-white/10 backdrop-blur-md">
        <CardHeader>
          <CardTitle className="text-xl font-bold text-white">Connected Wallet</CardTitle>
          <CardDescription className="text-gray-400">Manage your Web3 wallet connection.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between p-4 rounded-xl border border-white/10 bg-white/5">
            <div className="flex items-center gap-4">
              <div className="p-3 rounded-full bg-blue-500/20">
                <Wallet className="w-6 h-6 text-blue-400" />
              </div>
              <div>
                <p className="font-medium text-white">
                  {isConnected ? 'Wallet Connected' : 'No Wallet Connected'}
                </p>
                <p className="text-sm text-gray-400">
                  {isConnected 
                    ? `${address?.slice(0, 6)}...${address?.slice(-4)}`
                    : 'Connect your wallet to interact with DAOs'}
                </p>
              </div>
            </div>
            {isConnected ? (
              <Button variant="outline" className="border-red-500/20 text-red-400 hover:bg-red-500/10" onClick={() => disconnect()}>
                Disconnect
              </Button>
            ) : (
              <Button 
                variant="outline" 
                className="border-white/20 text-white hover:bg-white/10"
                onClick={() => {
                  if (injectedConnector) {
                    connect({ connector: injectedConnector });
                  } else if (connectors.length > 0) {
                    connect({ connector: connectors[0] });
                  } else {
                    toast({ title: 'No wallet found', description: 'Please install MetaMask or another Web3 wallet.', variant: 'destructive' });
                  }
                }}
              >
                Connect Wallet
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
