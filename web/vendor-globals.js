/* Normalises the globals exposed by the vendored libraries.
   bcryptjs 2.4.3 exposes window.dcodeIO.bcrypt (not window.bcrypt), so the
   app code can simply use window.bcrypt. Runs after the vendored scripts. */
(function () {
  if (!window.bcrypt && window.dcodeIO && window.dcodeIO.bcrypt) {
    window.bcrypt = window.dcodeIO.bcrypt;
  }
})();
