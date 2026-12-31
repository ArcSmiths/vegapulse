const inlineAppstoreEdition = ({types: t}, {isAppstore}) => ({
  name: 'inline-appstore-edition',
  visitor: {
    ReferencedIdentifier(path) {
      if (path.node.name === '__VEGAPULSE_APPSTORE_EDITION__') {
        path.replaceWith(t.booleanLiteral(isAppstore));
      }
    },
  },
});

module.exports = (api) => {
  const isAppstore = api.cache.using(() => process.env.VITE_APPSTORE_EDITION === 'true');
  return {
    presets: ['module:@react-native/babel-preset'],
    plugins: [[inlineAppstoreEdition, {isAppstore}]],
  };
};
