import React from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from '@/components/ui/button';
import { Eye, Shield, Zap } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { WorkspaceHeader } from '@/components/layouts/WorkspaceHeader';
import { useDaoContext } from '@/contexts/dao-context';

/**
 * Elders Dashboard Page
 * 
 * Displays the three specialized governance elders:
 * - ELD-SCRY: Surveillance & threat detection
 * - ELD-LUMEN: Code review & smart contract auditing
 * - ELD-CIPHER: Encryption & security management
 */

interface ElderInfo {
  id: string;
  name: string;
  title: string;
  icon: React.ReactNode;
  description: string;
  capabilities: string[];
  status: 'active' | 'monitoring' | 'pending';
  color: string;
}

export default function EldersPage() {
  const navigate = useNavigate();
  const { selectedDaoId } = useDaoContext();
  const elders: Array<ElderInfo & { route: string; actionLabel: string }> = [
    {
      id: 'scry',
      name: 'ELD-SCRY',
      title: 'Surveillance & Risk Elder',
      icon: <Eye className="w-8 h-8" aria-hidden="true" />,
      description: 'Threat detection, anomaly monitoring and community risk insights.',
      capabilities: [
        'Real-time threat monitoring',
        'Behavior pattern analysis',
        'Risk scoring & forecasting',
        'Member activity surveillance',
        'Anomaly detection',
      ],
      status: 'active',
      color: 'emerald',
      route: selectedDaoId ? `/dao/${selectedDaoId}/rules` : '/morio-hub',
      actionLabel: selectedDaoId ? 'Open Community Rules' : 'Open Morio Hub',
    },
    {
      id: 'lumen',
      name: 'ELD-LUMEN',
      title: 'Auditing & Policy Elder',
      icon: <Zap className="w-8 h-8" aria-hidden="true" />,
      description: 'Proposal review, treasury policy checks and contract safety.',
      capabilities: [
        'Proposal & treasury policy checks',
        'Smart contract security review',
        'Execution readiness verification',
        'Vulnerability detection',
        'Best practices enforcement',
      ],
      status: 'active',
      color: 'amber',
      route: selectedDaoId ? `/dao/${selectedDaoId}/governance` : '/proposals',
      actionLabel: selectedDaoId ? 'Open Community Decisions' : 'Open Proposals',
    },
    {
      id: 'cipher',
      name: 'ELD-CIPHER',
      title: 'Security & Treasury Elder',
      icon: <Shield className="w-8 h-8" aria-hidden="true" />,
      description: 'Multisig signers, timelock controls and secure community operations.',
      capabilities: [
        'Multisig & signer safeguards',
        'Key management & rotation',
        'Secure data storage',
        'Communication privacy',
        'Compliance verification',
      ],
      status: 'active',
      color: 'blue',
      route: selectedDaoId ? `/dao/${selectedDaoId}/treasury#signers` : '/session-settings',
      actionLabel: selectedDaoId ? 'Open Treasury Signers' : 'Open Security Settings',
    },
  ];

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'active':
        return 'bg-success/15 text-success border border-success/30';
      case 'monitoring':
        return 'bg-warning/15 text-warning border border-warning/30';
      case 'pending':
        return 'bg-muted text-muted-foreground border border-border';
      default:
        return 'bg-muted text-muted-foreground border border-border';
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 pb-24 sm:px-6">
      <WorkspaceHeader
        environment="okedi"
        title="The Three Elders"
        description="Automated governance, auditing and security agents protecting your community."
      />

      {/* Elders Grid */}
      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        {elders.map((elder) => (
          <Card key={elder.id} className="overflow-hidden hover:shadow-md transition-all">
            <CardHeader className="pb-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="text-primary">
                    {elder.icon}
                  </div>
                  <div>
                    <CardTitle className="text-lg">{elder.name}</CardTitle>
                    <CardDescription className="text-sm">{elder.title}</CardDescription>
                  </div>
                </div>
                <Badge className={getStatusColor(elder.status)}>
                  {elder.status.charAt(0).toUpperCase() + elder.status.slice(1)}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">
                {elder.description}
              </p>
              
              <div className="space-y-2">
                <h4 className="text-sm font-semibold text-foreground">
                  Key Capabilities:
                </h4>
                <ul className="space-y-1">
                  {elder.capabilities.map((capability, idx) => (
                    <li key={idx} className="text-xs text-muted-foreground flex items-center gap-2">
                      <span className="w-1.5 h-1.5 rounded-full bg-primary shrink-0" />
                      {capability}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="pt-4 border-t border-border">
                <Button
                  variant="outline"
                  className="w-full min-h-10"
                  onClick={() => navigate(elder.route)}
                >
                  {elder.actionLabel} →
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* System Overview */}
      <Card>
        <CardHeader>
          <CardTitle>How The Three Elders Work Together</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            <div className="space-y-2 rounded-lg bg-muted/60 border border-border p-4">
              <h4 className="font-semibold text-foreground">
                🛡️ Protection Layer
              </h4>
              <p className="text-sm text-muted-foreground">
                ELD-SCRY monitors threats and patterns. ELD-CIPHER secures communications. Together they protect your community.
              </p>
            </div>
            <div className="space-y-2 rounded-lg bg-muted/60 border border-border p-4">
              <h4 className="font-semibold text-foreground">
                ⚙️ Quality Layer
              </h4>
              <p className="text-sm text-muted-foreground">
                ELD-LUMEN reviews proposals and treasury rules to ensure safety before execution.
              </p>
            </div>
            <div className="space-y-2 rounded-lg bg-muted/60 border border-border p-4">
              <h4 className="font-semibold text-foreground">
                🔄 Integration Layer
              </h4>
              <p className="text-sm text-muted-foreground">
                All three elders coordinate insights across governance, treasury, and member operations.
              </p>
            </div>
          </div>

          <div className="pt-4 border-t border-border">
            <p className="text-sm text-muted-foreground">
              <strong className="text-foreground">Status:</strong> All three elders are active. Select a community to inspect rules, governance decisions, and treasury signers.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
