const args = new URLSearchParams(location.search);

// the form poster is fed from user-editable service templates; a malformed
// template must fail visibly instead of leaving this page hanging
const fail = () => {
  document.body.textContent = 'Malformed post data';
};

let fields;
try {
  fields = JSON.parse(args.get('data'));
}
catch (e) {
  fail();
  fields = null;
}

const href = args.get('href');
if (!/^https?:\/\//i.test(href || '')) {
  fail();
}
else if (Array.isArray(fields) && fields.every(field =>
  Array.isArray(field) && field.length === 2 &&
  typeof field[0] === 'string' && typeof field[1] === 'string'
)) {
  const form = document.createElement('form');
  form.setAttribute('method', 'post');
  form.setAttribute('accept-charset', 'UTF-8');
  form.setAttribute('action', href);

  for (const [name, value] of fields) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
}
else {
  fail();
}
