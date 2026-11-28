// Pure sign-in validation so rules are unit-tested and shared by the form.
export const MIN_PASSWORD_LENGTH=8;
export const isValidEmail=(v:string):boolean=>/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());
export function passwordProblem(v:string):string|null{
  if(v.length<MIN_PASSWORD_LENGTH)return 'Use at least '+MIN_PASSWORD_LENGTH+' characters.';
  if(!/[A-Za-z]/.test(v)||!/\d/.test(v))return 'Include at least one letter and one number.';
  return null;
}
/** Maps Firebase Auth error codes to plain-language messages. Never reveals whether an email is registered. */
export function authErrorMessage(e:unknown):string{
  const code=typeof e==='object'&&e&&'code' in e?String((e as {code:unknown}).code):'';
  switch(code){
    case 'auth/invalid-credential':case 'auth/wrong-password':case 'auth/user-not-found':case 'auth/invalid-email':return 'Email or password is incorrect.';
    case 'auth/email-already-in-use':return 'Could not create the account with those details. Try signing in instead.';
    case 'auth/weak-password':return 'Choose a stronger password.';
    case 'auth/too-many-requests':return 'Too many attempts. Wait a few minutes and try again.';
    case 'auth/network-request-failed':return 'Network error. Check your connection and try again.';
    default:return e instanceof Error&&e.message?e.message:'Authentication failed.';
  }
}
