import { PuniPlusIcon } from '../icons';
import { PuniButton } from './button';

export const primary = <PuniButton>Save</PuniButton>;

export const withIcon = (
  <PuniButton>
    <PuniPlusIcon />
    Add
  </PuniButton>
);

export const disabled = <PuniButton disabled>Saving</PuniButton>;

export const submit = <PuniButton type="submit">Sign in</PuniButton>;

export const asLink = (
  <PuniButton asChild>
    <a href="#settings">Settings</a>
  </PuniButton>
);
