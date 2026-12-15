import { authClient } from '../../auth-client';
import { PuniAlert, PuniButton, PuniCard } from '../../kit';

export function PuniHomePage() {
  const { data: signedIn, isPending, error } = authClient.useSession();
  if (isPending) return <PuniCard title="PUNI" description="Asking auth who you are" />;
  if (error !== null) {
    return (
      <PuniAlert variant="destructive" title="Auth did not answer">
        {error.message}
      </PuniAlert>
    );
  }
  if (signedIn === null) {
    return (
      <PuniCard title="PUNI" description="You are not signed in.">
        <a href="/sign-in">Sign in</a>
      </PuniCard>
    );
  }
  return (
    <PuniCard title="PUNI" description={`Signed in as ${signedIn.user.email}`}>
      <PuniButton variant="outline" onClick={() => void authClient.signOut()}>
        Sign out
      </PuniButton>
    </PuniCard>
  );
}
