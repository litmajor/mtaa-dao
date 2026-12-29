
import React, { useEffect, useState } from 'react';
import { AlertTriangle, Clock, Shield, Phone } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { authClient } from '@/utils/authClient';

interface EligibilityCheck {
  canCreate: boolean;
  reason?: string;
  cooldownEndsAt?: string;
}

export function DaoCreationEligibilityCheck() {
  const [eligibility, setEligibility] = useState<EligibilityCheck | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    checkEligibility();
  }, []);

  const checkEligibility = async () => {
    try {
      const data = await authClient.get('/api/dao-abuse-prevention/check-eligibility');
      if (data.success) {
        setEligibility(data.data);
      } else {
        setUnavailable(true);
      }
    } catch (error) {
      console.error('Failed to check eligibility', error);
      setUnavailable(true);
    } finally {
      setLoading(false);
    }
  };

  if (loading) return null;

  if (unavailable) {
    return (
      <Alert variant="destructive" className="mb-6">
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription className="ml-2">
          Eligibility could not be verified. Please try again before creating a DAO.
        </AlertDescription>
      </Alert>
    );
  }

  if (!eligibility?.canCreate) {
    return (
      <Alert variant="destructive" className="mb-6">
        <AlertTriangle className="h-4 w-4" />
        <AlertDescription className="ml-2">
          {eligibility?.reason || 'Eligibility could not be verified.'}
          {eligibility?.cooldownEndsAt && (
            <div className="mt-2 flex items-center gap-2">
              <Clock className="w-4 h-4" />
              <span className="text-sm">
                Available: {new Date(eligibility.cooldownEndsAt).toLocaleDateString()}
              </span>
            </div>
          )}
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Card className="mb-6 bg-green-50 border-green-200">
      <CardContent className="pt-4">
        <div className="flex items-center gap-2 text-green-700">
          <Shield className="w-5 h-5" />
          <span className="font-medium">You're eligible to create a DAO</span>
          <Badge variant="secondary" className="ml-auto">Verified</Badge>
        </div>
      </CardContent>
    </Card>
  );
}
